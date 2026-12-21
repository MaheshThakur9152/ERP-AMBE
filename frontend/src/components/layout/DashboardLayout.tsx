import React from 'react';
import { Sidebar } from './Sidebar';
import { SidebarProvider, useSidebar } from './SidebarContext';
import { CommandPalette } from './CommandPalette';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Outlet } from 'react-router-dom';

const DashboardMain: React.FC = () => {
  const { collapsed, isMobile } = useSidebar();
  const isSidebarHidden = !isMobile && collapsed;

  return (
    <div className="flex h-screen bg-[#F8FAFC] text-gray-900 overflow-hidden font-sans">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 bg-[#F8FAFC] overflow-y-auto">
        <main
          className={`flex-1 p-4 pt-14 md:p-8 md:pt-8 transition-[padding] duration-200 ease-in-out ${
            isSidebarHidden ? 'md:pl-16' : ''
          }`}
        >
          <Outlet />
        </main>
      </div>
      <CommandPalette />
    </div>
  );
};

export const DashboardLayout: React.FC = () => {
  return (
    <TooltipProvider delayDuration={120}>
      <SidebarProvider>
        <DashboardMain />
      </SidebarProvider>
    </TooltipProvider>
  );
};
