/**
 * Canonical Z-Index Scale (Single Source of Truth for all layered overlays, portals & chrome).
 *
 * Strict invariant:
 *   TOOLTIP (900) < CONTEXT_MENU (1100) < DRAWER (1200) < MODAL (1400)
 *   < CONFIRM_DIALOG (1500) < LIGHTBOX (1600) < POPOVER / <Select> (1800)
 *   < TOAST & GLOBAL_ERROR (2000) < TOP_PROGRESS (2100)
 */
export const Z_LAYERS = {
  TOOLTIP: 'z-[900]',
  CONTEXT_MENU: 'z-[1100]',
  DRAWER: 'z-[1200]',
  MODAL: 'z-[1400]',
  CONFIRM_DIALOG: 'z-[1500]',
  LIGHTBOX: 'z-[1600]',
  POPOVER: 'z-[1800]',
  TOAST: 'z-[2000]',
  TOP_PROGRESS: 'z-[2100]',
} as const;
