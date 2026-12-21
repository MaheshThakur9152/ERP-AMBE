import React from 'react';
import { Sidebar } from './Sidebar';
import { SidebarProvider } from './SidebarContext';
import { CommandPalette } from './CommandPalette';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Outlet } from 'react-router-dom';

export const DashboardLayout: React.FC = () => {
  return (
    <TooltipProvider delayDuration={120}>
      <SidebarProvider>
        <div className="flex h-screen bg-[#F8FAFC] text-gray-900 overflow-hidden font-sans">
          <Sidebar />
          <div className="flex-1 flex flex-col min-w-0 bg-[#F8FAFC] overflow-y-auto">
            <main className="flex-1 p-4 pt-14 md:p-8 md:pt-8">
              <Outlet />
            </main>
          </div>
          <CommandPalette />
        </div>
      </SidebarProvider>
    </TooltipProvider>
  );
};
