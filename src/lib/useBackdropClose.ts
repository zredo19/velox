import { useCallback, useRef, type MouseEvent } from "react";

/**
 * Returns backdrop mouse handlers that close a modal ONLY when a primary-button click
 * starts AND finishes directly on the backdrop itself. Dragging text selection from
 * inside an input or modal body out onto the backdrop will never dismiss the dialog.
 */
export function useBackdropClose(onClose: () => void) {
  const startedOnBackdropRef = useRef(false);

  const onMouseDown = useCallback((e: MouseEvent<HTMLElement>) => {
    startedOnBackdropRef.current = e.button === 0 && e.target === e.currentTarget;
  }, []);

  const onMouseUp = useCallback((e: MouseEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) {
      startedOnBackdropRef.current = false;
    }
  }, []);

  const onClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const shouldClose = startedOnBackdropRef.current && e.target === e.currentTarget;
      startedOnBackdropRef.current = false;
      if (shouldClose) onClose();
    },
    [onClose],
  );

  return { onMouseDown, onMouseUp, onClick };
}
