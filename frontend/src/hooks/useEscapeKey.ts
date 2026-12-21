import { useEffect, useRef } from 'react';

type EscapeEntry = {
  id: symbol;
  handler: () => void;
};

const escapeStack: EscapeEntry[] = [];
let listenerAttached = false;

function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
    return;
  }

  // Only trigger if no Radix dialog/popover/menu currently has focus and handles Escape itself.
  // Radix Dialog stops/prevents Escape when open; checking aria-modal Radix portals adds extra safety.
  const openRadixDialog = document.querySelector('[role="dialog"][data-state="open"]');
  if (openRadixDialog) {
    return;
  }

  const top = escapeStack[escapeStack.length - 1];
  if (top) {
    event.preventDefault();
    event.stopPropagation();
    top.handler();
  }
}

function attachGlobalListener() {
  if (!listenerAttached && typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = true;
  }
}

function detachGlobalListenerIfEmpty() {
  if (listenerAttached && escapeStack.length === 0 && typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = false;
  }
}

/**
 * Registers a close callback on a global LIFO Escape key stack.
 * Pressing Escape closes only the topmost active modal/overlay.
 */
export function useEscapeKey(isActive: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isActive) return;

    const entry: EscapeEntry = {
      id: Symbol('escape-entry'),
      handler: () => onCloseRef.current(),
    };

    escapeStack.push(entry);
    attachGlobalListener();

    return () => {
      const idx = escapeStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        escapeStack.splice(idx, 1);
      }
      detachGlobalListenerIfEmpty();
    };
  }, [isActive]);
}
