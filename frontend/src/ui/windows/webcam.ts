import { createBottomWindow, bottomWindowHeight } from './bottom-window'
import { isMaximized, PG_TAB } from '../page-layout'
import { refreshWebcamStreams, returnWebcamToUICustomizer, selectedTab, startWebcamStreams, stopWebcamStreams } from '../../octoprint/view-models'
import type { ControlViewModel } from '../../octoprint/view-models'
import type { Settings } from '../../settings'

/** Placeholder for restoring the webcam containers to their original position */
let restorePlaceholder: Comment | null = null

/* ---- Webcam docking ---- */

/**
 * Finds OctoPrint's webcam containers
 * @returns The webcam plugins container (on OctoPrint 1.9+) or the legacy control tab containers
 */
function getWebcamContainers (): JQuery<HTMLElement> {
  const plugins = $('#webcam_plugins_container')
  return plugins.length ? plugins : $('#webcam_video_container, #webcam_container')
}

/**
 * Moves the webcam containers into the window
 * @param controlVM - OctoPrint control view model
 */
function dockWebcam (controlVM: ControlViewModel): void {
  const containers = getWebcamContainers()
  const rotator = $('#webcam_rotator')
  const rotatorTaken = containers.is('#webcam_container') && rotator.length > 0 && !rotator.closest('#webcam_container').length

  if (!containers.length || (containers.parent().is('#pg-webcam') && !rotatorTaken)) return

  // Keep the placeholder from the first dock if another plugin moved the containers meanwhile
  if (!restorePlaceholder) {
    restorePlaceholder = document.createComment('pg-webcam-placeholder')
    containers[0].before(restorePlaceholder)
  }
  containers.prependTo('#pg-webcam')

  if (containers.is('#webcam_plugins_container')) {
    refreshWebcamStreams(controlVM)
  } else {
    // Reclaim pieces UICustomizer may have moved to its sidebar widget or hidden
    if (rotatorTaken) $('#webcam_container').append(rotator)
    if ($('#UICWebCamWidget').length) containers.removeClass('UICHideHard').css('display', '')

    startWebcamStreams(controlVM)
  }
}

/**
 * Puts the webcam containers back in their original position
 * @param controlVM - OctoPrint control view model
 */
function undockWebcam (controlVM: ControlViewModel): void {
  if (!restorePlaceholder) return

  const placeholder = restorePlaceholder
  const containers = getWebcamContainers()
  if (containers.parent().is('#pg-webcam')) containers.each(function () { placeholder.before(this) })
  placeholder.remove()
  restorePlaceholder = null

  // Hand the webcam to the UICustomizer sidebar widget, unless its zoom is open
  if (!$('#UICWebCamFull').length) returnWebcamToUICustomizer()

  // The UICustomizer sidebar widget keeps the legacy streams running
  if (containers.is('#webcam_plugins_container')) refreshWebcamStreams(controlVM)
  else if (!$('#UICWebCamWidget').length) stopWebcamStreams(controlVM)
}

/* ---- Window ---- */

/** Markup of the webcam window */
const WINDOW_MARKUP = '<div id="pg-webcam"></div>'

/**
 * Resizes the webcam window
 * @param height - Height in px
 */
function applyWebcamHeight (height: number): void {
  const webcam = $('#pg-webcam')
  if (!webcam.length) return

  // The docked content derives its height from the width, so steer the width toward the target height
  const rect = webcam[0].getBoundingClientRect()
  if (Math.abs(rect.height - height) < 1) return
  const aspect = rect.height ? rect.width / rect.height : 16 / 9
  webcam.css('width', Math.round(height * aspect) + 'px')
}

/**
 * Shows or hides the webcam window to match the current settings, docking or undocking the webcam containers
 * @param settings - Plugin frontend settings
 * @param controlVM - OctoPrint control view model
 */
export function updateWebcamWindow (settings: Settings, controlVM: ControlViewModel): void {
  const webcamContainersAvailable = getWebcamContainers().length > 0

  $('.pg-view #pg-webcam').toggleClass('pg-hidden', !settings.showWebcam || !webcamContainersAvailable)
  if (settings.showWebcam) applyWebcamHeight(bottomWindowHeight(settings, 'webcamHeight'))

  // Dock only while the window is actually visible: our tab selected, maximized, and the setting enabled
  const visible = webcamContainersAvailable && settings.showWebcam &&
    selectedTab() === PG_TAB && isMaximized()
  if (visible) dockWebcam(controlVM)
  else undockWebcam(controlVM)
}

/**
 * Creates the webcam window
 * @param settings - Plugin frontend settings
 * @param controlVM - OctoPrint control view model
 */
export function initWebcamWindow (settings: Settings, controlVM: ControlViewModel): void {
  $('.pg-view').append(WINDOW_MARKUP)
  const webcam = $('#pg-webcam')

  createBottomWindow(settings, {
    $element: webcam,
    heightSetting: 'webcamHeight',
    applyHeight: applyWebcamHeight,
    handles: ['top', 'left']
  })

  // Dock the webcam again when another plugin takes it away
  new MutationObserver(() => updateWebcamWindow(settings, controlVM)).observe(webcam[0], { childList: true, subtree: true })

  // Keep double clicks from opening the UICustomizer zoom
  webcam[0].addEventListener('dblclick', (event) => {
    if (webcam.has('.UICWebCamClick').length) event.stopPropagation()
  }, true)
}
