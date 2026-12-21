import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FileText,
  Kanban,
  BookOpen,
  Users,
  CalendarCheck,
  Calculator,
  CreditCard,
  Gift,
  FileSpreadsheet,
  Wallet,
  Briefcase,
  MapPin,
  FolderArchive,
  Building2,
  ShieldCheck,
  Package,
  Sparkles,
  FilePlus2,
  LogOut,
  PanelLeft,
  Archive,
} from 'lucide-react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { useAuth } from '@/features/auth/context/AuthContext';
import { useSidebar } from './SidebarContext';

export const OPEN_COMMAND_PALETTE_EVENT = 'ambe:open-command-palette';

interface NavEntry {
  label: string;
  to: string;
  icon: React.ReactNode;
  keywords?: string;
  superAdminOnly?: boolean;
}

const INVOICE_ROUTES: NavEntry[] = [
  { label: 'Invoice Hub', to: '/invoice-hub', icon: <FileText />, keywords: 'billing bills dashboard home' },
  { label: 'Invoice Tracker', to: '/invoice-tracker', icon: <Kanban />, keywords: 'pipeline status kanban' },
  { label: 'Outstanding Ledger', to: '/ledger', icon: <BookOpen />, keywords: 'payments pending dues balance legacy' },
  { label: 'Invoice Vault', to: '/invoice-vault', icon: <Archive />, keywords: 'signed archive uploads' },
  { label: 'Smart Generator', to: '/smart-generator', icon: <Sparkles />, keywords: 'create new tax invoice generate' },
  { label: 'Material Generator', to: '/material-generator', icon: <FilePlus2 />, keywords: 'material bill invoice' },
  { label: 'Invoices', to: '/invoices', icon: <FileText />, keywords: 'all invoices list' },
];

const STAFF_ROUTES: NavEntry[] = [
  { label: 'Staff', to: '/employees', icon: <Users />, keywords: 'employees workers directory onboarding' },
  { label: 'Attendance', to: '/attendance', icon: <CalendarCheck />, keywords: 'sheet grid daily muster wo' },
  { label: 'Attendance Calculator', to: '/attendance-calculator', icon: <Calculator />, keywords: 'hours days compute' },
  { label: 'Payroll', to: '/payroll', icon: <CreditCard />, keywords: 'salary wages run pf esic' },
  { label: 'Bonus', to: '/bonus', icon: <Gift />, keywords: 'incentive payout diwali' },
  { label: 'Payslips', to: '/payslips', icon: <FileSpreadsheet />, keywords: 'salary slip pdf' },
  { label: 'Advances', to: '/advances', icon: <Wallet />, keywords: 'loan uniform deduction' },
  { label: 'Deployments', to: '/deployments', icon: <Briefcase />, keywords: 'assign site shift' },
];

const MASTER_ROUTES: NavEntry[] = [
  { label: 'Sites', to: '/sites', icon: <MapPin />, keywords: 'clients locations rate card work order' },
  { label: 'Documents', to: '/documents', icon: <FolderArchive />, keywords: 'files uploads compliance' },
  { label: 'Entities', to: '/entities', icon: <Building2 />, keywords: 'companies profiles gstin' },
  { label: 'Materials', to: '/materials', icon: <Package />, keywords: 'inventory items rate' },
  {
    label: 'Security Center',
    to: '/security-center',
    icon: <ShieldCheck />,
    keywords: 'users roles admin audit locks',
    superAdminOnly: true,
  },
];

export const CommandPalette: React.FC = () => {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { isSuperAdmin, signOut } = useAuth();
  const { toggleSidebar } = useSidebar();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };

    const handleOpenEvent = () => setOpen(true);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
    };
  }, []);

  const runAction = useCallback((fn: () => void) => {
    setOpen(false);
    fn();
  }, []);

  const renderGroup = (heading: string, items: NavEntry[]) => {
    const visible = items.filter((item) => !item.superAdminOnly || isSuperAdmin);
    if (visible.length === 0) return null;

    return (
      <CommandGroup heading={heading}>
        {visible.map((item) => (
          <CommandItem
            key={item.to}
            value={`${item.label} ${item.keywords || ''} ${item.to}`}
            onSelect={() => runAction(() => navigate(item.to))}
          >
            <span className="text-slate-500">{item.icon}</span>
            <span>{item.label}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    );
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="Search pages or actions... (type to filter)" />
      <CommandList>
        <CommandEmpty>No matching pages or actions.</CommandEmpty>
        {renderGroup('Invoices & Billing', INVOICE_ROUTES)}
        <CommandSeparator />
        {renderGroup('Office Employee', STAFF_ROUTES)}
        <CommandSeparator />
        {renderGroup('Master Data & Admin', MASTER_ROUTES)}
        <CommandSeparator />
        <CommandGroup heading="Quick Actions">
          <CommandItem
            value="Toggle Sidebar Collapse Expand Menu"
            onSelect={() => runAction(() => toggleSidebar())}
          >
            <PanelLeft className="text-slate-500" />
            <span>Toggle Sidebar</span>
            <CommandShortcut>Ctrl+B</CommandShortcut>
          </CommandItem>
          <CommandItem
            value="Sign Out Logout Exit"
            onSelect={() => runAction(() => { void signOut(); })}
          >
            <LogOut className="text-red-500" />
            <span className="text-red-600">Sign Out</span>
            <CommandShortcut>Exit</CommandShortcut>
          </CommandItem>
        </CommandGroup>
      </CommandList>
      <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-3.5 py-2 text-[11px] text-slate-500">
        <div className="flex items-center gap-3">
          <span>
            <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px]">↑↓</kbd> Navigate
          </span>
          <span>
            <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px]">↵</kbd> Open
          </span>
          <span>
            <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px]">ESC</kbd> Close
          </span>
        </div>
        <span className="font-mono text-[10px] text-slate-400">Ctrl+K / ⌘K</span>
      </div>
    </CommandDialog>
  );
};
