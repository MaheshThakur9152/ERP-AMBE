import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useEscapeKey } from '@/hooks/useEscapeKey';

export const SIDEBAR_STORAGE_KEY = 'sidebar_collapsed';
export const SIDEBAR_KEYBOARD_SHORTCUT = 'b';
export const SIDEBAR_WIDTH_CLASS = 'w-64'; // 256px (16rem)
export const SIDEBAR_WIDTH_ICON_CLASS = 'w-16'; // 64px (4rem)
const MOBILE_BREAKPOINT_PX = 768;

export interface SidebarContextValue {
  state: 'expanded' | 'collapsed';
  collapsed: boolean;
  setCollapsed: (value: boolean) => void;
  toggleSidebar: () => void;
  isMobile: boolean;
  openMobile: boolean;
  setOpenMobile: (value: boolean) => void;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);

function readInitialCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function getIsMobile(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < MOBILE_BREAKPOINT_PX;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return target.isContentEditable;
}

export const SidebarProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [collapsed, setCollapsedState] = useState<boolean>(readInitialCollapsed);
  const [isMobile, setIsMobile] = useState<boolean>(getIsMobile);
  const [openMobile, setOpenMobile] = useState<boolean>(false);

  // Persist desktop collapse preference
  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(value));
    } catch (err) {
      console.warn('Failed to persist sidebar state:', err);
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    if (isMobile) {
      setOpenMobile((prev) => !prev);
      return;
    }
    setCollapsedState((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch (err) {
        console.warn('Failed to persist sidebar state:', err);
      }
      return next;
    });
  }, [isMobile]);

  // Track viewport size for responsive drawer behavior
  useEffect(() => {
    const handleResize = () => {
      const mobile = getIsMobile();
      setIsMobile(mobile);
      if (!mobile) {
        setOpenMobile(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Standard shadcn/VS Code shortcut: Ctrl+B / Cmd+B toggles sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === SIDEBAR_KEYBOARD_SHORTCUT &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSidebar]);

  // Close mobile drawer on Escape using the universal LIFO stack
  useEscapeKey(isMobile && openMobile, () => setOpenMobile(false));

  const value = useMemo<SidebarContextValue>(
    () => ({
      state: collapsed ? 'collapsed' : 'expanded',
      collapsed,
      setCollapsed,
      toggleSidebar,
      isMobile,
      openMobile,
      setOpenMobile,
    }),
    [collapsed, setCollapsed, toggleSidebar, isMobile, openMobile]
  );

  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
};

export function useSidebar(): SidebarContextValue {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    throw new Error('useSidebar must be used within a SidebarProvider');
  }
  return ctx;
}
