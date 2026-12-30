import type { PrettyGCodeApp } from '../app'

/**
 * Wires the "back to live" button
 * @param app - Application instance
 */
export function initBackToLiveButton (app: PrettyGCodeApp): void {
  $('.pg-back-to-live').on('click', () => app.setManualTracking(false))
}

/**
 * Shows or hides the "back to live" button
 * @param visible - True to show the button
 */
export function applyBackToLiveButtonVisibility (visible: boolean): void {
  $('.pg-back-to-live').toggleClass('pg-hidden', !visible)
}
