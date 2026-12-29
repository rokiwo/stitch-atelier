import { useEffect, useRef } from 'react';

interface BackNavigationOptions {
  hasOpenModal: boolean;
  closeTopModal: () => void;
  hasOpenDrawer: boolean;
  closeDrawer: () => void;
  onShowExitToast: (message: string) => void;
}

/**
 * Mobile / Android hardware back & gesture navigation guard:
 * 1. Closes open modals/dialogs first
 * 2. Closes mobile drawer / sub-view next
 * 3. On root studio screen, intercepts first back with "Press back again to exit" toast
 *    and only allows exit on a second tap within 2 seconds.
 */
export function useBackNavigation({
  hasOpenModal,
  closeTopModal,
  hasOpenDrawer,
  closeDrawer,
  onShowExitToast,
}: BackNavigationOptions): void {
  const lastBackRef = useRef<number>(0);
  const stateRef = useRef({
    hasOpenModal,
    closeTopModal,
    hasOpenDrawer,
    closeDrawer,
    onShowExitToast,
  });

  stateRef.current = {
    hasOpenModal,
    closeTopModal,
    hasOpenDrawer,
    closeDrawer,
    onShowExitToast,
  };

  useEffect(() => {
    // Push sentinel history entry so popstate fires before leaving the PWA
    window.history.pushState({ stitchAtelierGuard: true }, '');

    const onPopState = () => {
      const {
        hasOpenModal: modalOpen,
        closeTopModal: doCloseModal,
        hasOpenDrawer: drawerOpen,
        closeDrawer: doCloseDrawer,
        onShowExitToast: toast,
      } = stateRef.current;

      if (modalOpen) {
        doCloseModal();
        window.history.pushState({ stitchAtelierGuard: true }, '');
        return;
      }

      if (drawerOpen) {
        doCloseDrawer();
        window.history.pushState({ stitchAtelierGuard: true }, '');
        return;
      }

      const now = Date.now();
      if (now - lastBackRef.current < 2000) {
        // Allow actual back exit
        window.history.back();
      } else {
        lastBackRef.current = now;
        toast('もう一度戻ると終了します');
        window.history.pushState({ stitchAtelierGuard: true }, '');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, []);
}
