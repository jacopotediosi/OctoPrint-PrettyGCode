import type { Layer, ScenePoint, SlicerTimeMarks } from '../parsing/parsed-gcode'
import type { PrintExclusions } from '../print-exclusions'
import { SlicerTimeCalibration } from './slicer-time-calibration'

/** A non-empty layer in print order, carrying its offset into the global segment numbering */
export interface DrawnLayer {
  /** 1-based layer number */
  layerNumber: number
  /** Global segment index the layer starts at */
  firstGlobalSegmentIndex: number
  /** Drawn segments the layer is made of */
  segmentCount: number
  /** Segment endpoints as flat XYZ triplets */
  vertices: Float32Array
  /** Byte offset in the file of each segment's line */
  filePositions: Uint32Array
  /** Estimated seconds of each segment, the travel leading to it followed by its extrusion */
  durations: Float32Array
  /** One flag per segment, 1 where excluded from printing and 0 otherwise, null when none is */
  excludedFlags: Uint8Array | null
}

/** A point along the timeline: a segment (or the travel gap before it) and the fraction into it */
export interface TimelineSpot {
  /** Global index of the segment the point falls in, or of the one the gap leads to */
  globalSegmentIndex: number
  /** How far into the segment or the gap the point sits, from 0 to 1 */
  fraction: number
  /** Whether the point sits on the segment instead of the travel gap before it */
  onSegment: boolean
}

/**
 * How far behind the live print the shown nozzle trails to absorb bursty updates.
 * Higher looks smoother but lags real time more, lower tracks tighter but can stutter
 */
const NOZZLE_LAG_SECONDS = 1.5
/** Read position leap beyond which the nozzle snaps instead of sweeping the whole way (a seek, a mid-print reload) */
const NOZZLE_SNAP_SECONDS = 120

/** Estimated timeline of the print, mapping file progress to positions along the path */
export class PrintTimeline {
  /** Drawn layers in print order */
  readonly drawnLayers: DrawnLayer[] = []
  /** Total drawn segments across all layers */
  private totalSegments = 0

  /** Cumulative print time at each segment's start, travel gaps included */
  private segmentStartTimes = new Float64Array(0)

  /** Reshaping that brings the estimated durations onto the times the slicer states */
  private slicerTimeCalibration = new SlicerTimeCalibration(null, [])

  /** Timeline coordinate the nozzle has been eased to */
  private nozzleTime = 0
  /** Timeline coordinate of the printer's read position */
  private targetTime = 0
  /** Nozzle position in scene coordinates */
  private readonly nozzlePosition: ScenePoint = { x: 0, y: 0, z: 0 }

  /** Print exclusions of the loaded gcode */
  private readonly exclusions: PrintExclusions

  /**
   * @param exclusions - Print exclusions of the loaded gcode
   */
  constructor (exclusions: PrintExclusions) {
    this.exclusions = exclusions
  }

  /* ---- Indexing ---- */

  /**
   * (Re)builds the timeline from parsed layers
   * @param layers - Parsed gcode layers
   * @param slicerTimeMarks - Print times the slicer states along the file, null when it states none
   */
  build (layers: Layer[], slicerTimeMarks: SlicerTimeMarks | null): void {
    // Flatten the drawn layers into print order, tracking each one's running segment offset
    this.drawnLayers.length = 0
    let drawnSegments = 0
    layers.forEach((layer, i) => {
      if (layer.vertices.length <= 2) return // empty layers have no drawn object
      const segmentCount = layer.vertices.length / 6
      this.drawnLayers.push({ layerNumber: i + 1, firstGlobalSegmentIndex: drawnSegments, segmentCount, vertices: layer.vertices, filePositions: layer.filePositions, durations: layer.durations, excludedFlags: this.exclusions.classifyLayer(layer) })
      drawnSegments += segmentCount
    })
    this.totalSegments = drawnSegments

    this.slicerTimeCalibration = new SlicerTimeCalibration(slicerTimeMarks, this.drawnLayers)
    const { markFilePositions, stretchFactors, pauseSeconds } = this.slicerTimeCalibration

    // Timeline coordinate of every segment, counting the travel gaps between them, so the
    // nozzle can be eased along the whole path at each move's own pace
    const starts = new Float64Array(this.totalSegments)
    let time = 0
    let globalSegmentIndex = 0
    let markIndex = 0
    this.drawnLayers.forEach((layer) => {
      const durations = layer.durations
      const filePositions = layer.filePositions
      const excludedFlags = layer.excludedFlags
      for (let offset = 0, localSegmentIndex = 0; offset < durations.length; offset += 2, localSegmentIndex++) {
        while (markIndex < markFilePositions.length && markFilePositions[markIndex] <= filePositions[localSegmentIndex]) {
          time += pauseSeconds[markIndex]
          markIndex++
        }
        const stretchFactor = stretchFactors[markIndex]

        // Excluded segments take no time
        if (excludedFlags && excludedFlags[localSegmentIndex]) {
          starts[globalSegmentIndex] = time
        } else {
          time += durations[offset] * stretchFactor
          starts[globalSegmentIndex] = time
          time += durations[offset + 1] * stretchFactor
        }
        globalSegmentIndex++
      }
    })
    this.segmentStartTimes = starts

    // Start the nozzle from scratch on the new timeline
    this.nozzleTime = 0
    this.targetTime = 0
  }

  /* ---- Drawn layer lookup ---- */

  /**
   * Finds the first drawn layer reaching a point of the print
   * @param reaches - Callback telling whether a layer reaches that point
   * @returns Index of that layer among the drawn ones, past the last one when none reaches it
   */
  private firstLayerReaching (reaches: (layer: DrawnLayer) => boolean): number {
    const layers = this.drawnLayers
    let lo = 0; let hi = layers.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (reaches(layers[mid])) hi = mid
      else lo = mid + 1
    }
    return lo
  }

  /* ---- Reveal positions ---- */

  /**
   * Locates a reveal position by layer and within-layer segment
   * @param globalSegmentIndex - Global segment index of the reveal position
   * @returns The 1-based layer and its revealed segments
   */
  revealPosition (globalSegmentIndex: number): { layerNumber: number, segmentNumber: number } {
    const layerNumber = this.layerNumberAt(globalSegmentIndex)
    return { layerNumber, segmentNumber: Math.max(0, globalSegmentIndex - this.revealIndex(layerNumber, 0)) }
  }

  /**
   * Locates the reveal position a file position has got to
   * @param filePosition - Bytes of the file sent to the printer
   * @returns The 1-based layer and its revealed segments
   */
  revealPositionAt (filePosition: number): { layerNumber: number, segmentNumber: number } {
    return this.revealPosition(this.segmentsReadAt(filePosition))
  }

  /**
   * Finds the layer holding the last revealed segment
   * @param globalSegmentIndex - Global index of the reveal position
   * @returns The 1-based layer number, or 0 before the first segment
   */
  private layerNumberAt (globalSegmentIndex: number): number {
    const drawnLayerIndex = this.firstLayerReaching((layer) => layer.firstGlobalSegmentIndex >= globalSegmentIndex)
    return drawnLayerIndex > 0 ? this.drawnLayers[drawnLayerIndex - 1].layerNumber : 0
  }

  /**
   * Counts the drawn segments of a layer
   * @param layerNumber - 1-based layer number
   * @returns The drawn segment count, or 0 for an empty layer
   */
  layerSegmentCount (layerNumber: number): number {
    const layer = this.drawnLayers[this.drawnLayerIndex(layerNumber)]
    return layer?.layerNumber === layerNumber ? layer.segmentCount : 0
  }

  /**
   * Finds where a layer sits among the drawn ones
   * @param layerNumber - 1-based layer number
   * @returns Index of the first drawn layer reaching that number
   */
  private drawnLayerIndex (layerNumber: number): number {
    return this.firstLayerReaching((layer) => layer.layerNumber >= layerNumber)
  }

  /**
   * Maps a within-layer position to a global reveal index
   * @param layerNumber - 1-based layer number
   * @param revealedSegments - Revealed segments of that layer
   * @returns The global segment index to reveal up to
   */
  revealIndex (layerNumber: number, revealedSegments: number): number {
    const layer = this.drawnLayers[this.drawnLayerIndex(layerNumber)]

    // Past the last drawn layer
    if (!layer) return this.totalSegments

    // Layers with nothing drawn reveal up to where the next drawn one starts
    if (layer.layerNumber !== layerNumber) return layer.firstGlobalSegmentIndex

    return layer.firstGlobalSegmentIndex + Math.min(revealedSegments, layer.segmentCount)
  }

  /* ---- Print tracking ---- */

  /**
   * Moves the nozzle along the timeline toward the printer's read position
   * @param filePosition - Bytes of the file sent to the printer so far
   * @param deltaSeconds - Seconds elapsed since the previous call
   * @returns Where the nozzle now sits, or null when no gcode is indexed
   */
  advance (filePosition: number, deltaSeconds: number): TimelineSpot | null {
    if (!this.drawnLayers.length) return null

    // How much of the print has been sent to the printer so far
    this.targetTime = this.timeAfterSegments(this.segmentsReadAt(filePosition))

    // Follow that point smoothly: the nozzle stops when nothing new arrives and speeds up
    // after a burst of commands; it jumps only when the point is behind it or very far ahead
    const backlog = this.targetTime - this.nozzleTime
    if (backlog < 0 || backlog > NOZZLE_SNAP_SECONDS) this.nozzleTime = this.targetTime
    else this.nozzleTime += backlog * (1 - Math.exp(-deltaSeconds / NOZZLE_LAG_SECONDS))

    // Where along the timeline the nozzle sits: reveal, tip and nozzle model all derive from here
    const spot = this.locateTime(this.nozzleTime)
    this.updateNozzlePosition(spot)
    return spot
  }

  /**
   * Gets the estimated time the print has got through at a file position
   * @param filePosition - Bytes of the file sent to the printer
   * @returns The estimated seconds
   */
  estimatedSecondsAt (filePosition: number): number {
    return this.timeAfterSegments(this.segmentsReadAt(filePosition))
  }

  /**
   * Gets the estimated time the print has got through when a layer starts
   * @param layerNumber - 1-based layer number
   * @returns The estimated seconds
   */
  estimatedSecondsAtLayer (layerNumber: number): number {
    return this.timeAfterSegments(this.revealIndex(layerNumber, 0))
  }

  /**
   * Gets how long a layer takes to print
   * @param layerNumber - 1-based layer number
   * @returns The estimated seconds
   */
  layerSeconds (layerNumber: number): number {
    return this.estimatedSecondsAtLayer(layerNumber + 1) - this.estimatedSecondsAtLayer(layerNumber)
  }

  /**
   * Gets the timeline coordinate reached once a number of segments has been drawn
   * @param segments - Drawn segments passed
   * @returns The coordinate in seconds
   */
  private timeAfterSegments (segments: number): number {
    if (!this.totalSegments) return 0
    return segments < this.totalSegments ? this.segmentStartTimes[segments] : this.endTimeAt(this.totalSegments - 1)
  }

  /**
   * Counts the drawn segments a file position has passed
   * @param filePosition - Bytes of the file sent to the printer
   * @returns The number of drawn segments passed
   */
  private segmentsReadAt (filePosition: number): number {
    // First layer the read position has not passed whole
    const drawnLayerIndex = this.firstLayerReaching((layer) => layer.filePositions[layer.filePositions.length - 1] >= filePosition)

    // Past the last drawn layer
    const layer = this.drawnLayers[drawnLayerIndex]
    if (!layer) return this.totalSegments

    // The read position has not reached this layer
    const filePositions = layer.filePositions
    if (filePositions[0] > filePosition) return layer.firstGlobalSegmentIndex

    // Segments in this layer already read (binary search over the sorted file positions)
    let lo = 0; let hi = filePositions.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (filePositions[mid] < filePosition) lo = mid + 1
      else hi = mid
    }
    return layer.firstGlobalSegmentIndex + lo
  }

  /**
   * Finds the segment, or the travel gap before it, holding a timeline coordinate
   * @param time - Timeline coordinate in seconds
   * @returns The spot at that coordinate
   */
  private locateTime (time: number): TimelineSpot {
    const starts = this.segmentStartTimes

    // First segment starting past the coordinate (binary search)
    let lo = 0; let hi = starts.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] <= time) lo = mid + 1
      else hi = mid
    }

    // Before the first segment: sweep the travel gap that opens the print
    if (lo === 0) return { globalSegmentIndex: 0, fraction: starts[0] > 0 ? time / starts[0] : 0, onSegment: false }

    // The last segment started is the only one the coordinate can still fall in
    const current = lo - 1
    const start = starts[current]
    const end = this.endTimeAt(current)
    if (time < end) return { globalSegmentIndex: current, fraction: (time - start) / (end - start), onSegment: true }

    // Past the last segment
    if (lo >= starts.length) return { globalSegmentIndex: starts.length, fraction: 1, onSegment: false }

    // In the travel gap before the next segment
    const gap = starts[lo] - end
    return { globalSegmentIndex: lo, fraction: gap > 0 ? (time - end) / gap : 0, onSegment: false }
  }

  /**
   * Gets the timeline coordinate a segment ends at
   * @param globalSegmentIndex - Global segment index
   * @returns The coordinate in seconds
   */
  private endTimeAt (globalSegmentIndex: number): number {
    const { layer, localSegmentIndex } = this.segmentAt(globalSegmentIndex)!

    // Excluded segments take no time
    const extrusion = layer.excludedFlags?.[localSegmentIndex]
      ? 0
      : layer.durations[localSegmentIndex * 2 + 1] * this.slicerTimeCalibration.stretchFactorAt(layer.filePositions[localSegmentIndex])

    return this.segmentStartTimes[globalSegmentIndex] + extrusion
  }

  /* ---- Nozzle position ---- */

  /**
   * Moves the nozzle position to a timeline spot
   * @param spot - Timeline position
   */
  private updateNozzlePosition (spot: TimelineSpot): void {
    const position = this.nozzlePosition

    // Past the end: park on the last segment's endpoint
    if (spot.globalSegmentIndex >= this.totalSegments) {
      const last = this.segmentAt(this.totalSegments - 1)!
      const end = last.localSegmentIndex * 6 + 3
      position.x = last.layer.vertices[end]
      position.y = last.layer.vertices[end + 1]
      position.z = last.layer.vertices[end + 2]
      return
    }

    const segment = this.segmentAt(spot.globalSegmentIndex)!
    const vertices = segment.layer.vertices
    const offset = segment.localSegmentIndex * 6

    if (spot.onSegment) {
      // Along the segment being drawn
      position.x = vertices[offset] + (vertices[offset + 3] - vertices[offset]) * spot.fraction
      position.y = vertices[offset + 1] + (vertices[offset + 4] - vertices[offset + 1]) * spot.fraction
      position.z = vertices[offset + 2] + (vertices[offset + 5] - vertices[offset + 2]) * spot.fraction
    } else if (spot.globalSegmentIndex > 0) {
      // In a travel gap: glide from the previous segment's end to this one's start
      const previous = this.segmentAt(spot.globalSegmentIndex - 1)!
      const from = previous.layer.vertices
      const fromOffset = previous.localSegmentIndex * 6
      position.x = from[fromOffset + 3] + (vertices[offset] - from[fromOffset + 3]) * spot.fraction
      position.y = from[fromOffset + 4] + (vertices[offset + 1] - from[fromOffset + 4]) * spot.fraction
      position.z = from[fromOffset + 5] + (vertices[offset + 2] - from[fromOffset + 5]) * spot.fraction
    } else {
      // Wait at the start of the segment
      position.x = vertices[offset]
      position.y = vertices[offset + 1]
      position.z = vertices[offset + 2]
    }
  }

  /**
   * Moves the nozzle to a reveal position
   * @param layerNumber - 1-based layer number
   * @param revealedSegments - Revealed segments of that layer
   * @returns The nozzle position, or null when no gcode is indexed
   */
  moveNozzleTo (layerNumber: number, revealedSegments: number): ScenePoint | null {
    if (!this.drawnLayers.length) return null

    this.updateNozzlePosition({ globalSegmentIndex: this.revealIndex(layerNumber, revealedSegments), fraction: 0, onSegment: false })
    return this.nozzlePosition
  }

  /**
   * Gets the current nozzle position
   * @returns The position, or null until the print reaches the first segment
   */
  getNozzlePosition (): ScenePoint | null {
    return this.targetTime > 0 ? this.nozzlePosition : null
  }

  /* ---- Segment lookup ---- */

  /**
   * Resolves a global segment index to its layer and index within it
   * @param globalSegmentIndex - Global segment index to resolve
   * @returns The layer and the local segment index, or null when out of range
   */
  segmentAt (globalSegmentIndex: number): { layer: DrawnLayer, localSegmentIndex: number } | null {
    const drawnLayerIndex = this.firstLayerReaching((layer) => layer.firstGlobalSegmentIndex + layer.segmentCount > globalSegmentIndex)

    const layer = this.drawnLayers[drawnLayerIndex]
    return layer ? { layer, localSegmentIndex: globalSegmentIndex - layer.firstGlobalSegmentIndex } : null
  }
}
