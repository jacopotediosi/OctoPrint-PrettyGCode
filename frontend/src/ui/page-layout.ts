/* ---- Selectors ---- */

/** Selector of the plugin tab */
export const PG_TAB = '#tab_plugin_prettygcode'

/** Selector of the plugin settings tab */
export const PG_SETTINGS_TAB = '#settings_plugin_prettygcode'

/** Selector of the OctoPrint page container */
const PAGE_CONTAINER = '.page-container'

/** Class marking the page as filled by the plugin view */
const MAXIMIZED_CLASS = 'pg-maximized'

/* ---- Setup ---- */

/** Callback called after the page layout changes, null until the layout is set up */
let notifyLayoutChange: (() => void) | null = null

/**
 * Sets the page layout up
 * @param onLayoutChange - Callback called after the page layout changes
 */
export function initPageLayout (onLayoutChange: () => void): void {
  // Restore the maximized layout from the URL (bookmarked/embedded maximized view)
  if (new URLSearchParams(location.search).get('maximized')) {
    isMaximizedInWindow = true
    updatePageLayout()
  }

  notifyLayoutChange = onLayoutChange

  $(document).on('fullscreenchange', () => {
    if (!isFullscreen || document.fullscreenElement) return

    isFullscreen = false
    updatePageLayout()
  })
}

/* ---- Theme ---- */

/**
 * Repaints the page in the light or dark theme
 * @param darkMode - True for the dark theme
 */
export function applyPageTheme (darkMode: boolean): void {
  $('html').toggleClass('pg-dark', darkMode)
}

/* ---- Maximized view ---- */

/** True while the view fills the browser window, also underneath fullscreen */
let isMaximizedInWindow = false

/** True while the view fills the screen */
let isFullscreen = false

/** Vertical scroll of the page before the view was maximized, in pixels */
let scrollBeforeMaximized = 0

/**
 * Tells whether the plugin view fills the page
 * @returns True while the view is maximized, in the browser window or in fullscreen
 */
export function isMaximized (): boolean {
  return $(PAGE_CONTAINER).hasClass(MAXIMIZED_CLASS)
}

/** Brings the page up to date with the view being maximized or not */
function updatePageLayout (): void {
  const maximized = isMaximizedInWindow || isFullscreen

  if (maximized !== isMaximized()) {
    if (maximized) scrollBeforeMaximized = window.scrollY
    $(PAGE_CONTAINER).toggleClass(MAXIMIZED_CLASS, maximized)

    // Scroll to the maximized view, at the top of the page, or back to where the page was
    window.scrollTo(0, maximized ? 0 : scrollBeforeMaximized)
  }

  // Update maximized parameter in URL
  const url = new URL(window.location.href)
  if (isMaximizedInWindow) url.searchParams.set('maximized', '1')
  else url.searchParams.delete('maximized')
  history.replaceState(null, '', url)

  notifyLayoutChange?.()
}

/** Fills the page with the plugin view, or brings the rest of the page back */
export function toggleMaximized (): void {
  if (isFullscreen) {
    // Fullscreen goes back to the page it came from
    document.exitFullscreen()
  } else {
    isMaximizedInWindow = !isMaximizedInWindow
    updatePageLayout()
  }
}

/** Fills the screen with the plugin view, or brings the page back */
export async function toggleFullscreen (): Promise<void> {
  if (isFullscreen) {
    document.exitFullscreen()
  } else {
    await document.documentElement.requestFullscreen()
    isFullscreen = true
    updatePageLayout()
  }
}

/** Shrinks the plugin view back into its tab */
export function minimizeView (): void {
  isMaximizedInWindow = false

  if (isFullscreen) document.exitFullscreen()
  else updatePageLayout()
}
