/**
 * Lets a session dragged in the sidebar be dropped outside it (on the terminal area, to open
 * it in the split view) without the sidebar knowing what is there.
 */
export interface SessionDropTarget {
  /** The pointer moved to (x, y) while dragging; true when the target would take the drop. */
  hover(sessionId: string, x: number, y: number): boolean;
  /** The pointer left the target, or the drag was cancelled. */
  leave(): void;
  /** The session was released at (x, y). */
  drop(sessionId: string, x: number, y: number): void;
}

let currentTarget: SessionDropTarget | null = null;

/** Registers the drop target; returns the function that removes it. */
export function registerSessionDropTarget(target: SessionDropTarget): () => void {
  currentTarget = target;
  return () => {
    if (currentTarget === target) currentTarget = null;
  };
}

export function getSessionDropTarget(): SessionDropTarget | null {
  return currentTarget;
}
