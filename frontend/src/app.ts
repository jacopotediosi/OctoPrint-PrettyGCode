import { Settings, type SettingKey } from './settings'
import { Viewer } from './viewer/viewer'
import { BED_STENCIL_REF } from './viewer/bed'
import { loadGcodeFile, cancelGcodeLoad } from './gcode/parsing/loader'
import { ObservedPrintSpeed } from './gcode/timeline/observed-print-speed'
import { PrintTimeline } from './gcode/timeline/print-timeline'
import { PrintExclusions } from './gcode/print-exclusions'
import { GcodeModel } from './gcode/rendering/gcode-model'
import { initViewSettingsPanel, type ViewSettingsPanel } from './ui/view-settings/view-settings-panel'
import { saveDefaultViewSettings, updateDefaultViewSettingsPanel } from './ui/view-settings/default-view-settings-panel'
import { initDashboardWindow, updateDashboardWindow } from './ui/windows/dashboard'
import { initWebcamWindow, updateWebcamWindow } from './ui/windows/webcam'
import { initLayerSlider, updateLayerSliderMax, setLayerSliderValue, applyLayerSliderVisibility } from './ui/sliders/layer-slider'
import { initSegmentSlider, updateSegmentSliderMax, setSegmentSliderValue, applySegmentSliderVisibility } from './ui/sliders/segment-slider'
import { applyBackToLiveButtonVisibility, initBackToLiveButton } from './ui/back-to-live-button'
import { applyCameraControlsVisibility, initCameraControls } from './ui/camera-controls'
import { initToggleButtons } from './ui/toggle-buttons'
import { initLegend, updateLegend } from './ui/windows/legend'
import { setStatusBarTemperatures, applyStatusBarVisibility } from './ui/status-bar'
import { showLoadingScreen, hideLoadingScreen } from './ui/notices/loading-screen'
import { showLargeFileConfirmation, hideLargeFileConfirmation } from './ui/notices/large-file-confirmation'
import { emptyGcode, type ParsedGcode, type ScenePoint } from './gcode/parsing/parsed-gcode'
import type { SegmentColoring } from './gcode/colors/color-modes'
import { clamp } from './utils/numbers'
import { applyPageTheme, initPageLayout, minimizeView, PG_SETTINGS_TAB, PG_TAB } from './ui/page-layout'
import { updateTopLeftWindows } from './ui/windows/top-left-windows'
import { cancelObjectTag, defaultViewSettings, g90InfluencesExtruder, isPluginEnabled, largeFileThresholdBytes, onPrinterProfileChange, printerProfileBedVolume, printerProfileNozzleDiameter, showSettingsDialog, DEFAULT_BED_VOLUME, DEFAULT_NOZZLE_DIAMETER_MM } from './octoprint/view-models'
import type { ControlViewModel, PrinterProfilesViewModel, SettingsViewModel } from './octoprint/view-models'
import type { ObjectCancelledPayload, PluginMessagePayload, PrinterDataPayload, PrinterState } from './octoprint/push-payloads'
import type { BedVolume } from './viewer/bed'
import type { PrintProgressUpdate } from './viewer/viewer'

/** Main plugin container, orchestrating all its components */
export class PrettyGCodeApp {
  /* ---- OctoPrint view models ---- */

  /** OctoPrint control view model */
  private readonly controlVM: ControlViewModel
  /** OctoPrint printer profiles view model */
  private readonly printerProfilesVM: PrinterProfilesViewModel
  /** OctoPrint settings view model */
  private readonly settingsVM: SettingsViewModel

  /* ---- Components ---- */

  /** Plugin frontend settings */
  readonly settings = new Settings()
  /** The 3D view */
  private readonly viewer = new Viewer(this.settings, () => this.bedVolume, () => this.nozzleDiameter, (deltaSeconds) => this.advancePrintProgress(deltaSeconds))
  /** Print exclusions of the loaded gcode */
  private readonly exclusions = new PrintExclusions(this.settings)
  /** Print timeline of the loaded gcode */
  private readonly printTimeline = new PrintTimeline(this.exclusions)
  /** Speed the running print is going at */
  private readonly observedPrintSpeed = new ObservedPrintSpeed()
  /** The rendered gcode model */
  private readonly gcodeModel = new GcodeModel(this.settings, () => this.nozzleDiameter, this.printTimeline, BED_STENCIL_REF)
  /** The panel editing the view settings of this browser */
  private viewSettingsPanel!: ViewSettingsPanel

  /* ---- Printer profile ---- */

  /** Print bed geometry */
  private bedVolume: BedVolume = DEFAULT_BED_VOLUME
  /** Nozzle diameter in mm from the active printer profile */
  private profileNozzleDiameter = DEFAULT_NOZZLE_DIAMETER_MM

  /* ---- Loaded gcode ---- */

  /** Parsed gcode of the currently loaded job */
  private parsedGcode: ParsedGcode | null = null
  /** Belt printer gantry angle the loaded gcode was parsed with */
  private parsedBeltPrinterGantryAngle: number | null = null

  /* ---- Current job ---- */

  /** Server path of the currently loaded job */
  private currentJobPath = ''
  /** Upload date of the currently loaded job */
  private currentJobDate = 0
  /** Size in bytes of the currently loaded job */
  private currentJobSize = 0
  /** Whether the user approved loading the current job despite its size */
  private largeFileApproved = false
  /** Id of the most recent gcode load */
  private loadSequence = 0

  /* ---- Print progress ---- */

  /** Latest printer state reported by OctoPrint */
  private currentPrinterState: PrinterState | null = null
  /** Bytes of the job file sent to the printer so far */
  private currentFilePosition = 0

  /* ---- View state ---- */

  /** Whether the plugin view has been initialized */
  private viewInitialized = false
  /** 1-based current layer */
  private _currentLayerNumber = 0
  /** Revealed segments of the current layer */
  private _currentSegmentNumber = 0
  /** Whether the user left the running print to browse the gcode by hand */
  private manualTracking = false

  /**
   * @param viewModels - OctoPrint view models
   */
  constructor ({ controlVM, printerProfilesVM, settingsVM }: { controlVM: ControlViewModel, printerProfilesVM: PrinterProfilesViewModel, settingsVM: SettingsViewModel }) {
    this.controlVM = controlVM
    this.printerProfilesVM = printerProfilesVM
    this.settingsVM = settingsVM
  }

  /* ---- OctoPrint events ---- */

  /**
   * Reacts to an OctoPrint tab switch, bringing the view up to date
   * @param current - Selector of the now selected tab
   * @param previous - Selector of the previously selected tab
   */
  onTabChange (current: string, previous: string): void {
    if (current === PG_TAB) {
      if (!this.viewInitialized) {
        // Load settings, layered over the defaults configured on the server
        this.settings.load(defaultViewSettings(this.settingsVM))

        // Printer profile, synced now and on every change
        this.updatePrinterProfile()
        onPrinterProfileChange(this.printerProfilesVM, () => this.updatePrinterProfile())

        // 3D view
        this.viewer.init()
        this.viewer.add(this.gcodeModel.linesGroup)
        this.viewer.add(this.exclusions.regionMarkersGroup)

        // UI controls
        initPageLayout(() => this.updateWindowStates())
        this.viewSettingsPanel = initViewSettingsPanel(this)
        initLayerSlider(this)
        initSegmentSlider(this)
        initBackToLiveButton(this)
        initWebcamWindow(this.settings, this.controlVM)
        initDashboardWindow(this.settings)
        initToggleButtons(this)
        initCameraControls(this)
        initLegend(this)

        // Gcode and exclusions of the current job
        this.loadGcode(this.currentJobPath)
        this.fetchExclusions()

        // Apply the loaded settings
        this.applySettings(this.settings.keys())

        // Set view as initialized
        this.viewInitialized = true
      } else {
        this.updateWindowStates()
      }
    } else if (previous === PG_TAB) {
      minimizeView()
      this.updateWindowStates()
    }
  }

  /** Reacts to the OctoPrint settings dialog saving, handing it the edited default view settings */
  onSettingsBeforeSave (): void {
    saveDefaultViewSettings()
  }

  /** Reacts to the OctoPrint settings dialog closing, re-applying the view settings */
  onSettingsHidden (): void {
    if (!this.viewInitialized) return

    const changed = this.settings.load(defaultViewSettings(this.settingsVM))
    this.viewSettingsPanel.refresh()
    this.applySettings(changed)
  }

  /** Reacts to the OctoPrint settings dialog opening, bringing the plugin settings tab up to date */
  onSettingsShown (): void {
    updateDefaultViewSettingsPanel(this.settingsVM)
  }

  /**
   * Feeds the app OctoPrint's live printer data
   * @param data - OctoPrint current data payload
   */
  fromCurrentData (data: PrinterDataPayload): void {
    this.updatePrinterData(data)
    if (!this.viewInitialized) return

    setStatusBarTemperatures(data.temps)
  }

  /**
   * Feeds the app the printer data OctoPrint sends on connect
   * @param data - OctoPrint history data payload
   */
  fromHistoryData (data: PrinterDataPayload): void {
    this.updatePrinterData(data)
  }

  /**
   * Handles a plugin message broadcast by the OctoPrint server
   * @param plugin - Identifier of the sending plugin
   * @param data - Message payload
   */
  onDataUpdaterPluginMessage (plugin: string, data: PluginMessagePayload): void {
    if (this.exclusions.applyPluginMessage(plugin, data) && this.viewInitialized) this.updateView()
  }

  /**
   * Handles an object cancelled through the Cancel Object plugin
   * @param payload - Event payload
   */
  onObjectCancelled (payload: ObjectCancelledPayload): void {
    if (this.exclusions.addCancelledObject(payload.object_cancelled.object) && this.viewInitialized) this.updateView()
  }

  /**
   * Syncs the app with a printer data payload, loading the newly selected job if it changed
   * @param data - OctoPrint data payload
   */
  private updatePrinterData (data: PrinterDataPayload): void {
    // On a newly selected file, reload the gcode
    const job = data.job
    if (this.currentJobPath !== job.file.path || this.currentJobDate !== job.file.date) {
      this.currentJobPath = job.file.path
      this.currentJobDate = job.file.date
      this.currentJobSize = job.file.size
      this.largeFileApproved = false
      if (this.viewInitialized) this.loadGcode(this.currentJobPath)
    }

    // Live printer state and progress
    const wasBusy = this.isPrinterBusy(this.currentPrinterState)
    this.currentPrinterState = data.state
    this.currentFilePosition = data.progress.filepos

    // When the printer stops, reveal everything it got through, unless the user is browsing by hand
    if (wasBusy && !this.isPrinterBusy(data.state)) {
      if (!this.manualTracking) {
        const { layerNumber, segmentNumber } = this.printTimeline.revealPositionAt(this.currentFilePosition)
        this.setReveal(layerNumber, segmentNumber)
      }
      this.setManualTracking(false)
    }

    // Speed of the job the printer is on
    if (data.state.flags.printing) {
      this.observedPrintSpeed.track(data.progress.printTime, this.printTimeline.estimatedSecondsAt(this.currentFilePosition))
    } else {
      this.observedPrintSpeed.restart()
    }
  }

  /**
   * Tells whether the printer is working on a job
   * @param state - Printer state reported by OctoPrint, null before it reports one
   * @returns True while the printer prints or is paused
   */
  private isPrinterBusy (state: PrinterState | null): boolean {
    return state !== null && (state.flags.printing || state.flags.paused)
  }

  /* ---- Gcode loading ---- */

  /** How the segments of the loaded gcode take their color */
  get segmentColoring (): SegmentColoring {
    return this.gcodeModel.segmentColoring
  }

  /** Layer count of the loaded gcode */
  get layerCount (): number {
    return this.parsedGcode?.layers.length ?? 0
  }

  /** Angle between the belt and the printer gantry in degrees, null for non-belt printers */
  private get beltPrinterGantryAngle (): number | null {
    return this.settings.beltPrinter ? this.settings.beltPrinterGantryAngle : null
  }

  /**
   * Loads a job file and displays it in the 3D view
   * @param jobPath - Server path of the job file
   */
  private async loadGcode (jobPath: string): Promise<void> {
    // Supersede the load in flight and clear the view
    const sequence = ++this.loadSequence
    hideLoadingScreen()
    hideLargeFileConfirmation()
    this.unloadGcode()
    this.parsedBeltPrinterGantryAngle = this.beltPrinterGantryAngle

    // Ask before loading a large file, which takes long and can bog the browser down
    const largeFileThreshold = largeFileThresholdBytes(this.settingsVM)
    if (jobPath && !this.largeFileApproved && largeFileThreshold && this.currentJobSize > largeFileThreshold) {
      cancelGcodeLoad()
      showLargeFileConfirmation(this.currentJobSize, () => {
        this.largeFileApproved = true
        this.loadGcode(jobPath)
      })
      return
    }

    // Cover the view while the file loads
    showLoadingScreen()

    try {
      // Parse the file, stopping if a newer load has started meanwhile
      const parsedGcode = await loadGcodeFile(jobPath, cancelObjectTag(this.settingsVM), g90InfluencesExtruder(this.settingsVM), this.parsedBeltPrinterGantryAngle)
      if (sequence !== this.loadSequence) return

      // Take the parsed gcode
      this.parsedGcode = parsedGcode
      this.exclusions.setGcodeObjectNames(this.parsedGcode.objectNames)

      // Fit the camera limits to the model
      this.viewer.applyGcodeBounds(this.parsedGcode.bounds)

      // Index and draw the new gcode
      this.updateView()

      // Show the whole model: current layer at the top and the camera reset to the default view
      this.setCurrentLayerNumber(this.layerCount)
      this.resetCameraView()
      this.viewer.requestRender()

      // Follow the running print, if any
      this.setManualTracking(false)
    } catch (error) {
      if (sequence === this.loadSequence) console.error('PrettyGCode: gcode load failed', error)
    } finally {
      if (sequence === this.loadSequence) hideLoadingScreen()
    }
  }

  /** Empties the view of the loaded gcode */
  private unloadGcode (): void {
    this.parsedGcode = null
    this.updateView()
  }

  /* ---- Exclusions ---- */

  /** Fetches the current exclusions and applies them to the view */
  private async fetchExclusions (): Promise<void> {
    const enabledPlugins = {
      excludeRegion: isPluginEnabled(this.settingsVM, 'excluderegion'),
      cancelObject: isPluginEnabled(this.settingsVM, 'cancelobject')
    }
    if (await this.exclusions.fetch(enabledPlugins)) this.updateView()
  }

  /* ---- View updates ---- */

  /** (Re)indexes the loaded gcode and brings the view up to date */
  private updateView (): void {
    const gcode = this.parsedGcode ?? emptyGcode()

    this.printTimeline.build(gcode.layers, gcode.slicerTimeMarks)
    this.observedPrintSpeed.restart()
    this.gcodeModel.build(gcode)
    updateLegend(this)
    updateLayerSliderMax(this)
    updateSegmentSliderMax(this)
    this.updateLayerHighlight()
    this.updateWindowStates()
    this.viewer.requestRender()
  }

  /** (Re)applies the layer highlight setting to the displayed layer */
  private updateLayerHighlight (): void {
    this.gcodeModel.highlightLayer(this.currentLayerNumber)
    this.viewer.requestRender()
  }

  /* ---- Print tracking ---- */

  /**
   * Advances the displayed print progress for a new frame
   * @param deltaSeconds - Seconds elapsed since the previous call
   * @returns Whether the scene changed and the nozzle position to show, if any
   */
  private advancePrintProgress (deltaSeconds: number): PrintProgressUpdate {
    const trackingLivePrint = !this.manualTracking && this.isPrinterBusy(this.currentPrinterState)

    let needRender = false
    let nozzlePosition: ScenePoint | null = null

    if (trackingLivePrint) {
      // Reveal gcode up to where the nozzle has passed
      const spot = this.printTimeline.advance(this.currentFilePosition, deltaSeconds)
      if (spot) {
        this.gcodeModel.revealTo(spot)
        const { layerNumber, segmentNumber } = this.printTimeline.revealPosition(spot.globalSegmentIndex)
        this.setReveal(layerNumber, segmentNumber)
      }
      needRender = true
      nozzlePosition = this.printTimeline.getNozzlePosition()
    } else {
      // Reveal gcode up to the selected position
      needRender = this.gcodeModel.syncToLayerSegment(this.currentLayerNumber, this.currentSegmentNumber)

      // During a print, keep the nozzle on the selected position
      if (this.manualTracking) nozzlePosition = this.printTimeline.moveNozzleTo(this.currentLayerNumber, this.currentSegmentNumber)
    }

    // Highlight the revealed layer
    this.gcodeModel.highlightLayer(this.currentLayerNumber)

    return { needRender, nozzlePosition }
  }

  /* ---- UI events ---- */

  /** 1-based current layer */
  get currentLayerNumber (): number {
    return this._currentLayerNumber
  }

  /** Revealed segments of the current layer, 0 to its total */
  get currentSegmentNumber (): number {
    return this._currentSegmentNumber
  }

  /** Total segments the current layer is made of */
  get currentLayerSegmentCount (): number {
    return this.printTimeline.layerSegmentCount(this._currentLayerNumber)
  }

  /** Machine Z of the current layer */
  get currentLayerZ (): number {
    return this.parsedGcode?.layers[this._currentLayerNumber - 1]?.z ?? 0
  }

  /**
   * Gets how long the running print still takes to reach a layer
   * @param layerNumber - 1-based layer number
   * @returns The seconds left and whether the measurement behind them has stabilized, or null when
   * the print is not running, the gcode carries no slicer time marks, or the layer is already behind
   */
  secondsUntilLayer (layerNumber: number): { seconds: number, stabilized: boolean } | null {
    if (!this.currentPrinterState?.flags.printing || !this.parsedGcode?.slicerTimeMarks) return null

    const reachedSeconds = this.printTimeline.estimatedSecondsAt(this.currentFilePosition)
    const layerSeconds = this.printTimeline.estimatedSecondsAtLayer(layerNumber)
    if (layerSeconds <= reachedSeconds) return null

    return this.observedPrintSpeed.toRealSeconds(layerSeconds - reachedSeconds)
  }

  /**
   * Selects the current layer, revealing it whole
   * @param layerNumber - 1-based layer number
   */
  setCurrentLayerNumber (layerNumber: number): void {
    this.setReveal(layerNumber, this.printTimeline.layerSegmentCount(layerNumber))
  }

  /**
   * Reveals a part of the current layer, up to a within-layer segment
   * @param segmentNumber - Segments of the current layer to reveal
   */
  setCurrentSegmentNumber (segmentNumber: number): void {
    this._currentSegmentNumber = clamp(segmentNumber, 0, this.currentLayerSegmentCount)
    setSegmentSliderValue(this, this._currentSegmentNumber)
  }

  /**
   * Sets the reveal position and syncs both layer and segment sliders
   * @param layerNumber - 1-based layer number
   * @param segmentNumber - Revealed segments of that layer
   */
  private setReveal (layerNumber: number, segmentNumber: number): void {
    this._currentLayerNumber = layerNumber
    this._currentSegmentNumber = segmentNumber
    setLayerSliderValue(this, layerNumber)
    updateSegmentSliderMax(this)
  }

  /**
   * Turns manual tracking of the running print, if any, on or off
   * @param manual - True to enable manual tracking
   */
  setManualTracking (manual: boolean): void {
    this.manualTracking = manual && this.isPrinterBusy(this.currentPrinterState)
    applyBackToLiveButtonVisibility(this.manualTracking)
  }

  /** Opens the plugin settings tab */
  showPluginSettings (): void {
    showSettingsDialog(this.settingsVM, PG_SETTINGS_TAB)
  }

  /** Resets the camera to the default view */
  resetCameraView (): void {
    this.viewer.applyDefaultCameraView(true)
  }

  /**
   * (Re)applies the given settings to the view
   * @param keys - Names of the settings to apply
   */
  applySettings (keys: SettingKey[]): void {
    const toApply = new Set(keys)

    /**
     * Tells whether any of the given settings is among the ones to apply
     * @param names - Names of the settings to look for
     * @returns True when at least one of them is to apply
     */
    const anyOf = (...names: SettingKey[]): boolean => names.some((name) => toApply.has(name))

    const beltPrinterToApply = anyOf('beltPrinter', 'beltPrinterGantryAngle')
    const segmentColorsToApply = anyOf('colorMode', 'featureTypeColorRules', 'featureTypeDefaultColor')
    const beltPrinterChanged = beltPrinterToApply && this.beltPrinterGantryAngle !== this.parsedBeltPrinterGantryAngle

    // Belt printer changes require a reload, which rebuilds the model on its own
    if (beltPrinterChanged) this.loadGcode(this.currentJobPath)
    else if (anyOf('thickLines', 'showExcluded', 'showBed', 'showMirror')) this.gcodeModel.rebuild()
    else if (segmentColorsToApply) this.gcodeModel.recolor()

    if (segmentColorsToApply) updateLegend(this)

    if (anyOf('darkMode')) {
      applyPageTheme(this.settings.darkMode)
      this.viewer.applyTheme(this.settings.darkMode)
    }
    if (anyOf('antialias')) this.viewer.applyAntialias(this.settings.antialias)

    if (anyOf('navigationMode')) this.viewer.applyNavigationMode(this.settings.navigationMode)
    if (anyOf('projectionMode')) this.viewer.applyProjectionMode(this.settings.projectionMode)

    if (beltPrinterToApply) this.exclusions.placeRegionMarkers()

    if (anyOf('travelScope', 'travelColor')) this.gcodeModel.rebuildTravelLines()

    if (anyOf('showBed')) this.viewer.applyBedVisibility(this.settings.showBed)
    if (anyOf('showExclusionMarker')) this.exclusions.applyRegionMarkersVisibility(this.settings.showExclusionMarker)

    if (anyOf('highlightIntensity')) this.updateLayerHighlight()

    if (
      anyOf(
        'showStatusBar',
        'showLayerSlider',
        'showSegmentSlider',
        'showCameraControls',
        'showState',
        'showFiles',
        'showLegend',
        'showDashboard',
        'dashboardHeight',
        'showWebcam',
        'webcamHeight'
      )
    ) this.updateWindowStates()

    this.viewer.requestRender()
  }

  /** Shows or hides the view's controls and windows to match the current settings */
  updateWindowStates (): void {
    applyStatusBarVisibility(this.settings.showStatusBar)

    applyLayerSliderVisibility(this.settings.showLayerSlider)
    applySegmentSliderVisibility(this.settings.showSegmentSlider)
    if (!this.settings.showLayerSlider) this.setCurrentLayerNumber(this.layerCount)
    else if (!this.settings.showSegmentSlider) this.setCurrentSegmentNumber(this.currentLayerSegmentCount)

    applyCameraControlsVisibility(this.settings.showCameraControls)
    this.viewer.applyViewCubeVisibility(this.settings.showCameraControls)

    updateTopLeftWindows(this.settings, this.layerCount > 0)

    updateDashboardWindow(this.settings)
    updateWebcamWindow(this.settings, this.controlVM)
  }

  /* ---- Printer profile ---- */

  /** Nozzle diameter in mm the print is drawn with */
  private get nozzleDiameter (): number {
    return this.parsedGcode?.slicerNozzleDiameter ?? this.profileNozzleDiameter
  }

  /** Syncs the app with the active printer profile */
  private updatePrinterProfile (): void {
    // Keep the bed geometry in use when the profile states none
    const bedVolume = printerProfileBedVolume(this.printerProfilesVM)
    if (bedVolume) this.bedVolume = bedVolume

    this.profileNozzleDiameter = printerProfileNozzleDiameter(this.printerProfilesVM)

    this.gcodeModel.updateLineWidth()
    this.viewer.rebuildBed()
    this.viewer.resetCameraTarget()
    this.viewer.requestRender()
  }
}
