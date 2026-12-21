import React, { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  FileText,
  ChevronDown,
  Users,
  MapPin,
  Building2,
  Wallet,
  Kanban,
  BookOpen,
  ShieldCheck,
  ShieldAlert,
  LogOut,
  User,
  FolderArchive,
  Gift,
  CalendarCheck,
  Calculator,
  CreditCard,
  FileSpreadsheet,
  Briefcase,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Menu,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/features/auth/context/AuthContext';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { OPEN_COMMAND_PALETTE_EVENT } from './CommandPalette';
import {
  SIDEBAR_WIDTH_CLASS,
  SIDEBAR_WIDTH_ICON_CLASS,
  useSidebar,
} from './SidebarContext';

interface SidebarItem {
  label: string;
  to: string;
  icon: LucideIcon;
}

const INVOICE_ITEMS: SidebarItem[] = [
  { label: 'Invoice Hub', to: '/invoice-hub', icon: FileText },
  { label: 'Invoice Tracker', to: '/invoice-tracker', icon: Kanban },
  { label: 'Outstanding Ledger', to: '/ledger', icon: BookOpen },
];

const OFFICE_EMPLOYEE_ITEMS: SidebarItem[] = [
  { label: 'Staff', to: '/employees', icon: Users },
  { label: 'Attendance', to: '/attendance', icon: CalendarCheck },
  { label: 'Attendance Calculator', to: '/attendance-calculator', icon: Calculator },
  { label: 'Payroll', to: '/payroll', icon: CreditCard },
  { label: 'Bonus', to: '/bonus', icon: Gift },
  { label: 'Payslips', to: '/payslips', icon: FileSpreadsheet },
  { label: 'Advances', to: '/advances', icon: Wallet },
  { label: 'Deployments', to: '/deployments', icon: Briefcase },
];

const MASTER_ITEMS: SidebarItem[] = [
  { label: 'Sites', to: '/sites', icon: MapPin },
  { label: 'Documents', to: '/documents', icon: FolderArchive },
  { label: 'Entities', to: '/entities', icon: Building2 },
];

const GROUP_STORAGE_KEY = 'sidebar_expanded_groups';

function readInitialGroups(): { invoices: boolean; officeEmployee: boolean } {
  try {
    const raw = localStorage.getItem(GROUP_STORAGE_KEY);
    if (!raw) return { invoices: true, officeEmployee: true };
    const parsed = JSON.parse(raw);
    return {
      invoices: typeof parsed.invoices === 'boolean' ? parsed.invoices : true,
      officeEmployee: typeof parsed.officeEmployee === 'boolean' ? parsed.officeEmployee : true,
    };
  } catch {
    return { invoices: true, officeEmployee: true };
  }
}

interface NavItemTooltipProps {
  enabled: boolean;
  label: string;
  children: React.ReactElement;
}

const NavItemTooltip: React.FC<NavItemTooltipProps> = ({ enabled, label, children }) => {
  if (!enabled) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
};

export const Sidebar: React.FC = () => {
  const { signOut, isSuperAdmin, user } = useAuth();
  const location = useLocation();
  const { state, collapsed, toggleSidebar, isMobile, openMobile, setOpenMobile } = useSidebar();

  const [groups, setGroups] = useState(readInitialGroups);

  const toggleGroup = (key: 'invoices' | 'officeEmployee') => {
    setGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(GROUP_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  // Close mobile drawer automatically on route change
  useEffect(() => {
    if (isMobile && openMobile) {
      setOpenMobile(false);
    }
  }, [location.pathname, isMobile, openMobile, setOpenMobile]);

  // Inside the mobile drawer, always render the expanded layout
  const isIconCollapsed = !isMobile && collapsed;
  const roleLabel = isSuperAdmin ? 'SUPERADMIN' : 'ADMIN';
  const displayEmail =
    user?.email || (isSuperAdmin ? 'superadmin@facility.com' : 'admin@facility.com');

  const renderNavItem = (item: SidebarItem, nested = false) => {
    const Icon = item.icon;
    return (
      <NavItemTooltip key={item.to} enabled={isIconCollapsed} label={item.label}>
        <NavLink
          to={item.to}
          className={({ isActive }) =>
            `flex items-center rounded-lg text-xs font-semibold transition-colors duration-150 ${
              isIconCollapsed
                ? 'w-10 h-10 mx-auto justify-center'
                : `w-full gap-2.5 ${nested ? 'px-3 py-2' : 'px-3 py-2.5'}`
            } ${
              isActive
                ? 'bg-[#20B2AA] text-white shadow-md'
                : 'text-gray-300 hover:bg-white/10 hover:text-white'
            }`
          }
        >
          <Icon size={isIconCollapsed ? 18 : nested ? 14 : 18} className="shrink-0" />
          {!isIconCollapsed && <span className="truncate">{item.label}</span>}
        </NavLink>
      </NavItemTooltip>
    );
  };

  const renderGroup = (
    groupKey: 'invoices' | 'officeEmployee',
    label: string,
    Icon: LucideIcon,
    items: SidebarItem[]
  ) => {
    if (isIconCollapsed) {
      return (
        <div className="space-y-1">
          {items.map((item) => renderNavItem(item, false))}
        </div>
      );
    }

    const isExpanded = groups[groupKey];
    return (
      <div className="space-y-1">
        <button
          type="button"
          onClick={() => toggleGroup(groupKey)}
          aria-expanded={isExpanded}
          className="w-full flex justify-between items-center px-3 py-2.5 rounded-lg hover:bg-white/5 text-left text-gray-200 transition-colors cursor-pointer"
        >
          <div className="flex gap-2.5 items-center min-w-0">
            <Icon size={18} className="shrink-0" />
            <span className="text-xs font-semibold truncate">{label}</span>
          </div>
          <ChevronDown
            size={15}
            className={`transition-transform duration-200 text-gray-400 shrink-0 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </button>

        {isExpanded && (
          <div className="pl-2.5 space-y-1 bg-black/10 py-1.5 rounded-lg">
            {items.map((item) => renderNavItem(item, true))}
          </div>
        )}
      </div>
    );
  };

  const sidebarContent = (
    <aside
      data-state={isMobile ? 'expanded' : state}
      data-collapsible={isIconCollapsed ? 'icon' : ''}
      className={`${
        isIconCollapsed ? SIDEBAR_WIDTH_ICON_CLASS : SIDEBAR_WIDTH_CLASS
      } bg-[#34495E] text-white flex flex-col h-screen ${
        isMobile ? 'fixed inset-y-0 left-0 z-50' : 'sticky top-0 z-40'
      } shadow-2xl select-none flex-shrink-0 transition-[width,transform] duration-200 ease-in-out border-r border-white/10`}
    >
      {/* Sidebar Header */}
      <div
        className={`border-b border-gray-600/80 bg-[#2C3E50] flex flex-col gap-2.5 flex-shrink-0 ${
          isIconCollapsed ? 'p-2.5 items-center' : 'p-3.5'
        }`}
      >
        {isIconCollapsed ? (
          <NavItemTooltip enabled label="Expand sidebar (Ctrl+B)">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-expanded={false}
              aria-label="Expand sidebar"
              className="w-10 h-10 rounded-xl bg-[#20B2AA] hover:bg-[#1ca19a] text-white shadow-md flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <PanelLeftOpen className="w-5 h-5" />
            </button>
          </NavItemTooltip>
        ) : (
          <>
            <div className="flex items-center justify-between min-h-[40px] gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="bg-[#20B2AA] p-2 rounded-xl text-white shadow-md shrink-0">
                  <LayoutDashboard size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <h1 className="font-bold text-sm text-white leading-tight truncate">Ambe Admin</h1>
                  <span className="text-[10px] text-teal-300 font-mono">Enterprise Portal</span>
                </div>
              </div>

              <NavItemTooltip enabled={!isMobile} label="Collapse sidebar (Ctrl+B)">
                <button
                  type="button"
                  onClick={isMobile ? () => setOpenMobile(false) : toggleSidebar}
                  aria-expanded={isMobile ? openMobile : true}
                  aria-label={isMobile ? 'Close navigation menu' : 'Collapse sidebar'}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-gray-300 hover:text-white transition-colors cursor-pointer shrink-0"
                >
                  {isMobile ? <X className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
                </button>
              </NavItemTooltip>
            </div>

            {/* Role Badge Indicator */}
            <div className="flex items-center justify-between bg-black/25 px-2.5 py-1 rounded-lg border border-white/10">
              <span className="text-[10px] font-mono text-gray-300 font-medium">Role:</span>
              {isSuperAdmin ? (
                <span className="text-[10px] font-extrabold font-mono tracking-wider px-2 py-0.5 rounded bg-indigo-600 text-white flex items-center gap-1 border border-indigo-400/30">
                  <ShieldAlert size={11} />
                  <span>SUPERADMIN</span>
                </span>
              ) : (
                <span className="text-[10px] font-extrabold font-mono tracking-wider px-2 py-0.5 rounded bg-teal-600 text-white flex items-center gap-1 border border-teal-400/30">
                  <ShieldCheck size={11} />
                  <span>ADMIN</span>
                </span>
              )}
            </div>
          </>
        )}

        {/* Universal Quick Search Trigger (Ctrl+K) */}
        <NavItemTooltip enabled={isIconCollapsed} label="Quick Search (Ctrl+K)">
          <button
            type="button"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
            }}
            aria-label="Quick Search (Ctrl+K)"
            className={`flex items-center rounded-lg bg-black/20 hover:bg-black/35 border border-white/10 text-gray-300 hover:text-white text-xs transition-colors cursor-pointer ${
              isIconCollapsed ? 'w-10 h-10 justify-center' : 'w-full justify-between gap-2 px-2.5 py-1.5'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Search size={14} className="shrink-0 text-teal-300" />
              {!isIconCollapsed && <span className="truncate">Quick Search...</span>}
            </span>
            {!isIconCollapsed && (
              <kbd className="font-mono text-[10px] bg-white/10 px-1.5 py-0.5 rounded text-gray-200 border border-white/10 shrink-0">
                Ctrl K
              </kbd>
            )}
          </button>
        </NavItemTooltip>
      </div>

      {/* Nav Menu Items */}
      <nav className="flex-1 p-2.5 space-y-1 overflow-y-auto overflow-x-hidden sidebar-nav text-sm">
        {/* Security Center (SuperAdmin only) */}
        {isSuperAdmin && (
          <>
            <NavItemTooltip enabled={isIconCollapsed} label="Security Center">
              <NavLink
                to="/security-center"
                className={({ isActive }) =>
                  `flex items-center rounded-xl font-bold transition-colors duration-150 ${
                    isIconCollapsed
                      ? 'w-10 h-10 mx-auto justify-center'
                      : 'w-full justify-between px-3 py-2.5'
                  } ${
                    isActive
                      ? 'bg-[#20B2AA] text-white shadow-lg ring-2 ring-teal-400/40'
                      : 'bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 border border-teal-500/30'
                  }`
                }
              >
                <div className="flex gap-2.5 items-center min-w-0">
                  <ShieldCheck size={18} className="text-teal-300 shrink-0" />
                  {!isIconCollapsed && <span className="tracking-wide text-xs truncate">Security Center</span>}
                </div>
                {!isIconCollapsed && (
                  <span className="text-[9px] font-extrabold uppercase bg-teal-400/20 text-teal-200 px-1.5 py-0.5 rounded border border-teal-300/30 font-mono shrink-0">
                    LOCK
                  </span>
                )}
              </NavLink>
            </NavItemTooltip>
            <div className="border-t border-white/10 my-2 mx-1.5" />
          </>
        )}

        {/* Invoices Group */}
        {renderGroup('invoices', 'Invoices', FileText, INVOICE_ITEMS)}

        <div className="border-t border-white/10 my-2 mx-1.5" />

        {/* Office Employee Group */}
        {renderGroup('officeEmployee', 'Office Employee', Users, OFFICE_EMPLOYEE_ITEMS)}

        <div className="border-t border-white/10 my-2 mx-1.5" />

        {/* Master Data Items */}
        <div className="space-y-1">
          {MASTER_ITEMS.map((item) => renderNavItem(item, false))}
        </div>
      </nav>

      {/* Footer User Info & Sign Out */}
      <div className="p-2.5 border-t border-gray-600/80 bg-[#2C3E50]/60 flex flex-col gap-2 flex-shrink-0">
        <NavItemTooltip enabled={isIconCollapsed} label={`${displayEmail} (${roleLabel})`}>
          <div
            className={`flex items-center ${
              isIconCollapsed ? 'w-10 h-10 mx-auto justify-center' : 'gap-2.5 px-2 py-1'
            }`}
          >
            <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center text-teal-300 shrink-0 border border-white/10">
              <User size={14} />
            </div>
            {!isIconCollapsed && (
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-white truncate">{displayEmail}</p>
                <p className="text-[10px] text-gray-300 font-mono tracking-wider">ROLE: {roleLabel}</p>
              </div>
            )}
          </div>
        </NavItemTooltip>

        <NavItemTooltip enabled={isIconCollapsed} label="Sign Out">
          <button
            type="button"
            onClick={signOut}
            aria-label="Sign Out"
            className={`flex items-center justify-center text-red-300 hover:text-white rounded-lg hover:bg-red-500/20 transition-colors font-semibold text-xs border border-red-500/20 cursor-pointer ${
              isIconCollapsed ? 'w-10 h-10 mx-auto' : 'w-full gap-2 px-3 py-2'
            }`}
          >
            <LogOut size={15} className="shrink-0" />
            {!isIconCollapsed && <span>Sign Out</span>}
          </button>
        </NavItemTooltip>
      </div>
    </aside>
  );

  if (isMobile) {
    return (
      <>
        {!openMobile && (
          <button
            type="button"
            onClick={() => setOpenMobile(true)}
            aria-label="Open navigation menu"
            className="fixed top-3 left-3 z-40 p-2 rounded-lg bg-[#34495E] text-white shadow-lg border border-white/10 md:hidden cursor-pointer"
          >
            <Menu size={18} />
          </button>
        )}
        {openMobile && (
          <>
            <div
              className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] md:hidden"
              onClick={() => setOpenMobile(false)}
              aria-hidden="true"
            />
            {sidebarContent}
          </>
        )}
      </>
    );
  }

  return sidebarContent;
};
