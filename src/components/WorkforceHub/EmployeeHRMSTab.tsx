'use client';

import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Users,
  Plus,
  Search,
  Filter,
  Download,
  Upload,
  FileSpreadsheet,
  Edit,
  Trash2,
  Building2,
  CreditCard,
  Banknote,
  FileText,
  CheckCircle2,
  X,
  AlertCircle,
  Briefcase,
  ShieldCheck,
  KeyRound,
  Save,
  Printer,
  Sparkles,
  Eye,
  EyeOff,
  Calendar,
  Loader2,
  Layers,
  AlertTriangle,
  ArrowRight
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { collection, deleteDoc, doc, getDocs } from 'firebase/firestore';
import { db } from '@/src/lib/firebase';
import { COLLECTIONS, DepartmentDocument } from '@/src/config/schema';
import { submitPasswordResetRequest, logAuditEvent } from '@/src/lib/masterHub';
import { formatIndianName, isZeroOrPositive, formatCurrency, parseSafeDate, formatSafeDate } from '@/src/lib/projectUtils';
import {
  provisionUserAndEmployee,
  deleteUserAndEmployeeRecord,
  findEmployeeLinkedRecords,
  reassignEmployeeRecordsAndLog,
  OWNER_FALLBACK_NAME,
  OWNER_FALLBACK_EMAIL,
  EmployeeLinkedRecords,
  sanitizeFirestorePayload,
  cleanSpreadsheetText,
  parseSpreadsheetDateToIso,
  parseEmployeeSpreadsheetRows,
  formatExcelStringColumns
} from '@/src/lib/userService';
import { useDataCache } from '@/src/components/DataCacheContext';
import { useCompanySettings } from '@/src/lib/useCompanySettings';
import { STANDARD_DEPARTMENTS } from './DepartmentsTab';
import SearchableSelect from '@/src/components/SearchableSelect';
import { useDebounce } from '@/src/hooks/useDebounce';
import { withTimeout } from '@/src/lib/utils';
import TableSkeleton from '@/src/components/TableSkeleton';

/** Safe date formatter preventing [object Object] rendering across all viewports */
function formatSafeTableDate(val: any, fallback: string = '—'): string {
  if (!val) return fallback;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed === '[object Object]') return fallback;
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const parts = trimmed.split('-');
      if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
  }
  const parsed = parseSafeDate(val);
  if (parsed && !isNaN(parsed.getTime())) {
    return formatSafeDate(parsed, 'slash') || fallback;
  }
  return typeof val === 'string' && val !== '[object Object]' ? val : fallback;
}

function toInputDateString(val: any): string {
  return parseSpreadsheetDateToIso(val);
}

export interface AdminEmployee {
  id: string;
  empId: string;
  employeeId?: string;
  name: string;
  email: string;
  mobile?: string;
  phone?: string;
  department: string;
  designation: string;
  role?: string;
  dateOfJoining?: string;
  doj?: string;
  dateOfBirth?: string;
  dob?: string;
  basic?: number;
  basicPay?: number;
  bankName?: string;
  bank?: string;
  accountNumber?: string;
  accNo?: string;
  ifscCode?: string;
  ifsc?: string;
  pan?: string;
  panCardNumber?: string;
  aadhaarCardNumber?: string;
  houseAddress?: string;
  personalEmailAddress?: string;
  uan?: string;
  pfNo?: string;
  esicNo?: string;
  status?: 'active' | 'inactive' | 'on_leave';
  active?: boolean;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: any;
}

interface EmployeeHRMSTabProps {
  users: any[];
  setUsers?: React.Dispatch<React.SetStateAction<any[]>>;
  clients?: any[];
  setClients?: React.Dispatch<React.SetStateAction<any[]>>;
  projects?: any[];
  setProjects?: React.Dispatch<React.SetStateAction<any[]>>;
  isLoading?: boolean;
  initialDepartmentFilter?: string;
  onNavigateToSalaryStudio?: (employeeId?: string) => void;
  currentEmail?: string;
  currentRole?: string;
}

const BANK_PRESETS = [
  'HDFC Bank',
  'State Bank of India',
  'ICICI Bank',
  'Axis Bank',
  'Bank of Baroda',
  'Kotak Mahindra Bank',
  'Punjab National Bank',
  'IndusInd Bank',
  'Canara Bank',
  'Union Bank of India'
];

const ALL_ROLES_CATALOG = [
  { id: 'designer', label: 'Designer / Engineer' },
  { id: 'lead_designer', label: 'Lead Designer' },
  { id: 'sales', label: 'Sales Executive' },
  { id: 'manager', label: 'Department Manager' },
  { id: 'admin', label: 'System Admin' },
  { id: 'owner', label: 'Executive Owner' }
];

function safeIdString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? value.toLocaleString('fullwide', { useGrouping: false, maximumFractionDigits: 0 })
      : '';
  }
  return String(value).trim();
}

export default function EmployeeHRMSTab({
  users = [],
  setUsers,
  clients = [],
  setClients,
  projects = [],
  setProjects,
  isLoading = false,
  initialDepartmentFilter = 'all',
  onNavigateToSalaryStudio,
  currentEmail = 'owner@solarithmdesign.com',
  currentRole = 'admin'
}: EmployeeHRMSTabProps) {
  const {
    departments: cachedDepts,
    setCachedClients,
    setCachedProjects
  } = useDataCache();
  const { companySettings } = useCompanySettings();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Department catalog
  const departmentsList = useMemo(() => {
    if (cachedDepts && cachedDepts.length > 0) return cachedDepts;
    return STANDARD_DEPARTMENTS as DepartmentDocument[];
  }, [cachedDepts]);

  // Filters & Search
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebounce(searchTerm, 200);
  const effectiveSearchTerm = searchTerm.trim() === '' ? '' : debouncedSearchTerm;
  const [departmentFilter, setDepartmentFilter] = useState(initialDepartmentFilter);
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  // Sync initialDepartmentFilter if prop changes
  useEffect(() => {
    if (initialDepartmentFilter && initialDepartmentFilter !== 'all') {
      setDepartmentFilter(initialDepartmentFilter);
    }
  }, [initialDepartmentFilter]);

  // Masking toggles
  const [revealedBankIds, setRevealedBankIds] = useState<Set<string>>(new Set());
  const [revealedKycIds, setRevealedKycIds] = useState<Set<string>>(new Set());

  // Toast / Status notification
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 4000);
  };

  // Add / Edit Modal State
  const [isAddEditModalOpen, setIsAddEditModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<AdminEmployee | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Add / Edit Form State
  const [formData, setFormData] = useState({
    empId: '',
    name: '',
    email: '',
    mobile: '',
    department: 'Solar Engineering & Design',
    designation: 'Solar Engineer',
    role: 'designer',
    dateOfJoining: '',
    dateOfBirth: '',
    basic: 35000,
    bankName: 'HDFC Bank',
    accountNumber: '',
    ifscCode: '',
    pan: '',
    aadhaarCardNumber: '',
    houseAddress: '',
    personalEmailAddress: '',
    status: 'active' as 'active' | 'inactive' | 'on_leave'
  });

  // Delete & Transfer Confirm Modal State
  const [employeeToDelete, setEmployeeToDelete] = useState<AdminEmployee | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isScanningLinks, setIsScanningLinks] = useState(false);
  const [linkedRecords, setLinkedRecords] = useState<EmployeeLinkedRecords | null>(null);
  const [replacementDesignerEmail, setReplacementDesignerEmail] = useState<string>(OWNER_FALLBACK_EMAIL);
  const [isDeleting, setIsDeleting] = useState(false);

  // A4 Payslip Generator Modal State
  const [isPayslipModalOpen, setIsPayslipModalOpen] = useState(false);
  const [payslipEmployee, setPayslipEmployee] = useState<AdminEmployee | null>(null);
  const [payslipMonth, setPayslipMonth] = useState('December');
  const [payslipYear, setPayslipYear] = useState(2026);
  const [workingDays, setWorkingDays] = useState(30);
  const [daysPresent, setDaysPresent] = useState(26);
  const [paidLeaves, setPaidLeaves] = useState(2);
  const [unpaidLeaves, setUnpaidLeaves] = useState(2);
  const [specialAllowance, setSpecialAllowance] = useState(3000);
  const [bonusAmount, setBonusAmount] = useState(0);
  const [customPfDeduction, setCustomPfDeduction] = useState<number | null>(null);
  const [customPtDeduction, setCustomPtDeduction] = useState(200);
  const [customTdsDeduction, setCustomTdsDeduction] = useState(0);

  // Ingestion Preview Modal State
  const [importedRows, setImportedRows] = useState<any[]>([]);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [replaceEntireRoster, setReplaceEntireRoster] = useState(false);

  // Normalize employees
  const normalizedEmployees = useMemo<AdminEmployee[]>(() => {
    if (!Array.isArray(users)) return [];
    const seen = new Set<string>();

    return users.map((u, index) => {
      let id = u.id || `emp_${index + 1}`;
      if (seen.has(id)) id = `${id}-${index}`;
      seen.add(id);

      const empId = cleanSpreadsheetText(u.employeeId || u.empId) || `SDM-EMP-${String(index + 1).padStart(3, '0')}`;
      const name = formatIndianName(u.fullName || u.name || u.displayName || 'Unnamed Employee');
      const department = cleanSpreadsheetText(u.department || u.dept) || 'Solar Engineering & Design';
      const designation = cleanSpreadsheetText(u.designation) || 'Associate';
      const role = cleanSpreadsheetText(u.role) || 'designer';
      const rawBasic = u.basic ?? u.basicPay ?? u.baseSalary;
      const basic = isZeroOrPositive(rawBasic) ? Number(rawBasic) : 0;
      const bankName = cleanSpreadsheetText(u.bankName || u.bank);
      const accountNumber = cleanSpreadsheetText(safeIdString(u.accountNumber || u.accNo || ''));
      const ifscCode = cleanSpreadsheetText(u.ifscCode || u.ifsc);
      const rawDateOfJoining = parseSpreadsheetDateToIso(u.dateOfJoining || u.doj);
      const rawDateOfBirth = parseSpreadsheetDateToIso(u.dateOfBirth || u.dob);
      const dateOfJoining = formatSafeTableDate(rawDateOfJoining, '—');
      const dateOfBirth = formatSafeTableDate(rawDateOfBirth, '');
      const pan = cleanSpreadsheetText(u.panCardNumber || u.pan);
      const aadhaarCardNumber = cleanSpreadsheetText(safeIdString(u.aadhaarCardNumber || ''));
      const houseAddress = cleanSpreadsheetText(u.houseAddress || u.address);
      const personalEmailAddress = cleanSpreadsheetText(u.personalEmailAddress || u.personalEmail);
      const mobile = cleanSpreadsheetText(safeIdString(u.phone || u.mobile || ''));

      return {
        ...u,
        id,
        empId,
        employeeId: empId,
        name,
        email: cleanSpreadsheetText(u.email || u.officialEmail || u.officialWorkEmail),
        mobile,
        phone: mobile,
        department,
        designation,
        role,
        basic,
        basicPay: basic,
        bankName,
        accountNumber,
        ifscCode,
        rawDateOfJoining,
        rawDateOfBirth,
        dateOfJoining,
        dateOfBirth,
        pan,
        panCardNumber: pan,
        aadhaarCardNumber,
        houseAddress,
        personalEmailAddress,
        status: u.status || (u.active !== false ? 'active' : 'inactive'),
        active: (u.status || (u.active !== false ? 'active' : 'inactive')) === 'active'
      };
    });
  }, [users]);

  // Filtered employees
  const filteredEmployees = useMemo(() => {
    return normalizedEmployees.filter((emp) => {
      if (departmentFilter !== 'all') {
        const d = (emp.department || '').toLowerCase();
        if (!d.includes(departmentFilter.toLowerCase())) return false;
      }

      if (roleFilter !== 'all') {
        if ((emp.role || '').toLowerCase() !== roleFilter.toLowerCase()) return false;
      }

      if (statusFilter !== 'all') {
        if (emp.status !== statusFilter) return false;
      }

      if (effectiveSearchTerm.trim()) {
        const q = effectiveSearchTerm.toLowerCase().trim();
        return (
          emp.name.toLowerCase().includes(q) ||
          emp.empId.toLowerCase().includes(q) ||
          emp.email.toLowerCase().includes(q) ||
          emp.department.toLowerCase().includes(q) ||
          emp.designation.toLowerCase().includes(q) ||
          (emp.pan && emp.pan.toLowerCase().includes(q)) ||
          (emp.aadhaarCardNumber && emp.aadhaarCardNumber.includes(q)) ||
          (emp.personalEmailAddress && emp.personalEmailAddress.toLowerCase().includes(q))
        );
      }

      return true;
    });
  }, [normalizedEmployees, effectiveSearchTerm, departmentFilter, roleFilter, statusFilter]);

  // Dynamic Role Filtering based on Selected Department in Add/Edit Modal
  const activeAvailableRoles = useMemo(() => {
    const selectedDeptObj = departmentsList.find(
      (d) =>
        d.name.toLowerCase().trim() === formData.department.toLowerCase().trim() ||
        d.code.toLowerCase().trim() === formData.department.toLowerCase().trim()
    );

    if (selectedDeptObj && selectedDeptObj.availableRoles && selectedDeptObj.availableRoles.length > 0) {
      return ALL_ROLES_CATALOG.filter((r) => selectedDeptObj.availableRoles.includes(r.id));
    }
    return ALL_ROLES_CATALOG;
  }, [formData.department, departmentsList]);

  // Ensure role is valid whenever department changes
  useEffect(() => {
    if (activeAvailableRoles.length > 0) {
      const isCurrentRoleValid = activeAvailableRoles.some((r) => r.id === formData.role);
      if (!isCurrentRoleValid) {
        setFormData((prev) => ({ ...prev, role: activeAvailableRoles[0].id }));
      }
    }
  }, [formData.department, activeAvailableRoles, formData.role]);

  // Next sequence Employee ID generator
  const getNextEmployeeId = () => {
    const numbers = normalizedEmployees
      .map((e) => {
        const match = (e.empId || '').match(/\d+/);
        return match ? parseInt(match[0], 10) : 0;
      })
      .filter((n) => n > 0);
    const nextNum = numbers.length > 0 ? Math.max(...numbers) + 1 : normalizedEmployees.length + 1;
    return `SDM-EMP-${String(nextNum).padStart(3, '0')}`;
  };

  // Open Add Modal
  const handleOpenAddModal = () => {
    setEditingEmployee(null);
    setFormData({
      empId: getNextEmployeeId(),
      name: '',
      email: '',
      mobile: '',
      department: departmentsList[0]?.name || 'Solar Engineering & Design',
      designation: 'Solar Engineer',
      role: 'designer',
      dateOfJoining: new Date().toISOString().split('T')[0],
      dateOfBirth: '',
      basic: 35000,
      bankName: 'HDFC Bank',
      accountNumber: '',
      ifscCode: '',
      pan: '',
      aadhaarCardNumber: '',
      houseAddress: '',
      personalEmailAddress: '',
      status: 'active'
    });
    setModalError(null);
    setIsAddEditModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEditModal = (emp: AdminEmployee) => {
    setEditingEmployee(emp);
    setFormData({
      empId: emp.empId || emp.employeeId || '',
      name: emp.name || '',
      email: emp.email || '',
      mobile: emp.mobile || emp.phone || '',
      department: emp.department || 'Solar Engineering & Design',
      designation: emp.designation || 'Associate',
      role: emp.role || 'designer',
      dateOfJoining: toInputDateString(emp.rawDateOfJoining || emp.dateOfJoining || emp.doj),
      dateOfBirth: toInputDateString(emp.rawDateOfBirth || emp.dateOfBirth || emp.dob),
      basic: isZeroOrPositive(emp.basic) ? Number(emp.basic) : 0,
      bankName: cleanSpreadsheetText(emp.bankName),
      accountNumber: cleanSpreadsheetText(emp.accountNumber),
      ifscCode: cleanSpreadsheetText(emp.ifscCode),
      pan: cleanSpreadsheetText(emp.pan),
      aadhaarCardNumber: cleanSpreadsheetText(emp.aadhaarCardNumber),
      houseAddress: cleanSpreadsheetText(emp.houseAddress),
      personalEmailAddress: cleanSpreadsheetText(emp.personalEmailAddress),
      status: emp.status || 'active'
    });
    setModalError(null);
    setIsAddEditModalOpen(true);
  };

  // Save Employee with Dual-Collection Atomic Sync
  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.email.trim()) {
      setModalError('Full Name and Work Email are required.');
      return;
    }

    // PAN format validation: 10 chars, 5 letters, 4 digits, 1 letter
    if (formData.pan && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(formData.pan.toUpperCase())) {
      setModalError('Invalid PAN Format. Must be 10 characters (e.g. ABCDE1234F).');
      return;
    }

    // Aadhaar format validation: 12 digits
    if (formData.aadhaarCardNumber && !/^\d{12}$/.test(formData.aadhaarCardNumber.replace(/\s+/g, ''))) {
      setModalError('Aadhaar Number must be 12 numeric digits.');
      return;
    }

    try {
      setIsSaving(true);
      setModalError(null);

      const cleanBasic = isZeroOrPositive(formData.basic) ? Number(formData.basic) : 0;
      const cleanWorkEmail = cleanSpreadsheetText(formData.email).toLowerCase();
      const cleanPersonalEmail = cleanSpreadsheetText(formData.personalEmailAddress).toLowerCase();
      const cleanPayload = {
        ...formData,
        pan: cleanSpreadsheetText(formData.pan).toUpperCase(),
        panCardNumber: cleanSpreadsheetText(formData.pan).toUpperCase(),
        ifscCode: cleanSpreadsheetText(formData.ifscCode).toUpperCase(),
        aadhaarCardNumber: cleanSpreadsheetText(formData.aadhaarCardNumber).replace(/\s+/g, ''),
        personalEmail: cleanPersonalEmail,
        personalEmailAddress: cleanPersonalEmail,
        email: cleanWorkEmail,
        officialEmail: cleanWorkEmail,
        officialWorkEmail: cleanWorkEmail,
        workEmail: cleanWorkEmail,
        bankName: cleanSpreadsheetText(formData.bankName),
        accountNumber: cleanSpreadsheetText(formData.accountNumber),
        houseAddress: cleanSpreadsheetText(formData.houseAddress),
        basic: cleanBasic,
        basicPay: cleanBasic
      };

      // Atomic Dual-Collection Sync
      const result = await withTimeout(
        provisionUserAndEmployee(db, cleanPayload, {
          existingEmployee: editingEmployee || undefined,
          authUid: editingEmployee?.authUid || editingEmployee?.uid,
          existingMatches: users
        }),
        20000,
        'Saving employee record timed out. Please try again.'
      );

      // Update local state
      if (setUsers) {
        setUsers((prev) => {
          const updated = [...prev];
          const idx = updated.findIndex(
            (u) =>
              (u.id && (u.id === result.uid || u.id === editingEmployee?.id)) ||
              (u.email && u.email.toLowerCase() === cleanPayload.email.toLowerCase())
          );
          if (idx >= 0) {
            updated[idx] = { ...updated[idx], ...cleanPayload, id: result.uid, empId: result.empId };
          } else {
            updated.unshift({ ...cleanPayload, id: result.uid, empId: result.empId });
          }
          return updated;
        });
      }

      await logAuditEvent({
        action: editingEmployee ? 'EMPLOYEE_UPDATED' : 'EMPLOYEE_PROVISIONED',
        target: result.empId,
        actor: currentEmail,
        details: { name: cleanPayload.name, department: cleanPayload.department, role: cleanPayload.role }
      });

      showToast(`Employee record for ${cleanPayload.name} successfully saved!`, 'success');
      setIsAddEditModalOpen(false);
    } catch (err: any) {
      console.error('Error saving employee:', err);
      setModalError(err.message || 'Failed to save employee record.');
    } finally {
      setIsSaving(false);
    }
  };

  // Password Reset Approval Request
  const handleRequestPasswordReset = async (emp: AdminEmployee) => {
    if (!emp.email) {
      showToast('Cannot request password reset: work email is missing.', 'error');
      return;
    }
    try {
      showToast(`Requesting password reset approval for ${emp.name}...`, 'info');
      await submitPasswordResetRequest({
        requestedEmail: emp.email,
        email: emp.email,
        employeeId: emp.empId || emp.employeeId,
        name: emp.name,
        requestedBy: currentEmail
      });
      showToast(`Password reset approval requested for ${emp.email}!`, 'success');
    } catch (err: any) {
      console.error('Password reset request error:', err);
      showToast(err.message || 'Failed to request password reset', 'error');
    }
  };

  // Replacement designer options for Delete & Transfer Modal
  const replacementDesignerOptions = useMemo(() => {
    const deleteId = employeeToDelete?.id || '';
    const deleteEmail = String(employeeToDelete?.email || '').trim().toLowerCase();
    const deleteEmpId = String(employeeToDelete?.empId || '').trim().toUpperCase();

    const base: Array<{ value: string; label: string; name: string; email: string; isDesigner: boolean }> = [
      {
        value: OWNER_FALLBACK_EMAIL,
        label: `${OWNER_FALLBACK_NAME} (Default — ${OWNER_FALLBACK_EMAIL})`,
        name: OWNER_FALLBACK_NAME,
        email: OWNER_FALLBACK_EMAIL,
        isDesigner: false
      }
    ];

    const seen = new Set<string>([OWNER_FALLBACK_EMAIL.toLowerCase()]);
    for (const emp of normalizedEmployees) {
      if (emp.status === 'inactive' || emp.active === false) continue;
      if (deleteId && emp.id === deleteId) continue;
      const emailLower = String(emp.email || '').trim().toLowerCase();
      if (!emailLower || (deleteEmail && emailLower === deleteEmail)) continue;
      if (deleteEmpId && String(emp.empId || '').trim().toUpperCase() === deleteEmpId) continue;
      if (seen.has(emailLower)) continue;
      seen.add(emailLower);

      const roleText = String(emp.role || '').toLowerCase();
      const deptText = String(emp.department || '').toLowerCase();
      const isDesigner =
        roleText.includes('designer') ||
        roleText.includes('engineer') ||
        deptText.includes('design') ||
        deptText.includes('engineering');

      base.push({
        value: emailLower,
        label: `${emp.name} — ${emp.designation || emp.role || 'Staff'} (${emailLower})`,
        name: emp.name,
        email: emailLower,
        isDesigner
      });
    }

    const head = base[0];
    const rest = base.slice(1).sort((a, b) => {
      if (a.isDesigner !== b.isDesigner) return a.isDesigner ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return [head, ...rest];
  }, [normalizedEmployees, employeeToDelete]);

  // Open Delete & Transfer Modal and scan linked Clients & Projects
  const handleOpenDeleteModal = async (emp: AdminEmployee) => {
    setEmployeeToDelete(emp);
    setLinkedRecords(null);
    setReplacementDesignerEmail(OWNER_FALLBACK_EMAIL);
    setIsDeleteModalOpen(true);
    setIsScanningLinks(true);

    try {
      const scanResult = await withTimeout(
        findEmployeeLinkedRecords(db, emp, clients, projects),
        20000,
        'Scanning linked clients and projects timed out.'
      );
      setLinkedRecords(scanResult);
    } catch (err: any) {
      console.error('Error scanning linked employee records:', err);
      showToast(err?.message || 'Could not scan all linked records. Please retry.', 'error');
      setLinkedRecords({
        clients: [],
        salesProjects: [],
        designerProjects: [],
        allMatchedProjects: []
      });
    } finally {
      setIsScanningLinks(false);
    }
  };

  // Execute Reassignment + Employee Deletion
  const handleConfirmDelete = async () => {
    if (!employeeToDelete || isScanningLinks) return;
    try {
      setIsDeleting(true);

      const selectedOpt =
        replacementDesignerOptions.find((o) => o.value === replacementDesignerEmail) ||
        replacementDesignerOptions[0];
      const replacementDesigner = {
        name: selectedOpt?.name || OWNER_FALLBACK_NAME,
        email: selectedOpt?.email || OWNER_FALLBACK_EMAIL
      };

      let transferSummary = {
        clientsTransferred: 0,
        salesProjectsTransferred: 0,
        designerProjectsReassigned: 0
      };

      if (
        linkedRecords &&
        (linkedRecords.clients.length > 0 || linkedRecords.allMatchedProjects.length > 0)
      ) {
        const reassignResult = await withTimeout(
          reassignEmployeeRecordsAndLog(db, {
            employee: employeeToDelete,
            linkedRecords,
            replacementDesigner,
            actorEmail: currentEmail,
            ownerName: OWNER_FALLBACK_NAME,
            ownerEmail: OWNER_FALLBACK_EMAIL
          }),
          30000,
          'Reassigning linked records timed out.'
        );

        transferSummary = {
          clientsTransferred: reassignResult.counts.clientsTransferred,
          salesProjectsTransferred: reassignResult.counts.salesProjectsTransferred,
          designerProjectsReassigned: reassignResult.counts.designerProjectsReassigned
        };

        // Immediately sync local state & DataCacheContext
        if (reassignResult.updatedClients.length > 0) {
          const clientPatchMap = new Map(reassignResult.updatedClients.map((u) => [u.id, u.patch]));
          const applyClientPatches = (prev: any[]) =>
            prev.map((c) => {
              const patch = clientPatchMap.get(c.id);
              return patch ? { ...c, ...patch } : c;
            });
          if (setClients) {
            setClients((prev) => applyClientPatches(prev || []));
          }
          setCachedClients((prev) => (prev ? applyClientPatches(prev) : prev));
        }

        if (reassignResult.updatedProjects.length > 0) {
          const projectPatchMap = new Map(reassignResult.updatedProjects.map((u) => [u.id, u.patch]));
          const applyProjectPatches = (prev: any[]) =>
            prev.map((p) => {
              const patch = projectPatchMap.get(p.id);
              return patch ? { ...p, ...patch } : p;
            });
          if (setProjects) {
            setProjects((prev) => applyProjectPatches(prev || []));
          }
          setCachedProjects((prev) => (prev ? applyProjectPatches(prev) : prev));
        }
      }

      await withTimeout(
        deleteUserAndEmployeeRecord(
          db,
          employeeToDelete.id,
          employeeToDelete.authUid || employeeToDelete.uid,
          employeeToDelete.email,
          {
            empId: employeeToDelete.empId || employeeToDelete.employeeId,
            personalEmail: employeeToDelete.personalEmail || employeeToDelete.personalEmailAddress,
            officialEmail: employeeToDelete.officialEmail || employeeToDelete.officialWorkEmail,
            existingMatches: users
          }
        ),
        20000,
        'Deleting employee record timed out.'
      );

      if (setUsers) {
        setUsers((prev) => prev.filter((u) => u.id !== employeeToDelete.id && u.empId !== employeeToDelete.empId));
      }

      await logAuditEvent({
        action: 'EMPLOYEE_DELETED',
        target: employeeToDelete.empId || employeeToDelete.id,
        actor: currentEmail,
        details: {
          name: employeeToDelete.name,
          email: employeeToDelete.email,
          reassigned: transferSummary,
          replacementDesigner
        }
      });

      const parts: string[] = [];
      if (transferSummary.clientsTransferred > 0) {
        parts.push(`${transferSummary.clientsTransferred} client(s) to ${OWNER_FALLBACK_NAME}`);
      }
      if (transferSummary.salesProjectsTransferred > 0) {
        parts.push(`${transferSummary.salesProjectsTransferred} sales project(s) to ${OWNER_FALLBACK_NAME}`);
      }
      if (transferSummary.designerProjectsReassigned > 0) {
        parts.push(`${transferSummary.designerProjectsReassigned} designer project(s) to ${replacementDesigner.name}`);
      }

      showToast(
        parts.length > 0
          ? `Deleted ${employeeToDelete.name} and transferred ${parts.join(', ')}.`
          : `Deleted employee record for ${employeeToDelete.name}.`,
        parts.length > 0 ? 'success' : 'info'
      );
      setIsDeleteModalOpen(false);
      setEmployeeToDelete(null);
      setLinkedRecords(null);
    } catch (err: any) {
      console.error('Error deleting employee:', err);
      showToast(err?.message || 'Failed to delete employee record.', 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  // Spreadsheet Roster Ingestion
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      let rawJson: any[] = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const text = await file.text();
        const parsed = JSON.parse(text);
        rawJson = Array.isArray(parsed) ? parsed : [];
      } else {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array', cellDates: false });
        const wsName = wb.SheetNames[0];
        const ws = wb.Sheets[wsName];
        rawJson = XLSX.utils.sheet_to_json(ws, { raw: true, defval: '' });
      }

      if (rawJson.length === 0) {
        showToast('The selected file contains no readable rows.', 'error');
        return;
      }

      const mappedRows = parseEmployeeSpreadsheetRows(rawJson);
      if (mappedRows.length === 0) {
        showToast('No valid employee records found in the uploaded sheet.', 'error');
        return;
      }

      setReplaceEntireRoster(false);
      setImportedRows(mappedRows);
      setIsImportModalOpen(true);
    } catch (err) {
      console.error('Error parsing spreadsheet:', err);
      showToast('Failed to parse file. Please upload valid .xlsx, .csv, or .json file.', 'error');
    }
  };

  // Bulk Ingestion Execution
  const handleExecuteImport = async () => {
    try {
      setIsImporting(true);
      const provisionedEmpDocIds = new Set<string>();
      const provisionedUserUids = new Set<string>();
      const provisionedRecords: any[] = [];

      for (const row of importedRows) {
        const rawRowStatus = String(row?.status || '').trim().toLowerCase();
        const isDisabled = rawRowStatus === 'inactive' || rawRowStatus === 'disabled' || row?.active === false;
        const normalizedRow = {
          ...row,
          status: isDisabled ? 'inactive' : rawRowStatus === 'on_leave' || rawRowStatus === 'on leave' ? 'on_leave' : 'active',
          active: !isDisabled
        };
        const res = await withTimeout(
          provisionUserAndEmployee(db, normalizedRow),
          20000,
          `Importing "${row?.name || row?.email || 'employee'}" timed out.`
        );
        provisionedEmpDocIds.add(res.empId);
        provisionedUserUids.add(res.uid);
        provisionedRecords.push({
          ...res.payload,
          id: res.empId,
          empId: res.empId,
          employeeId: res.empId,
          uid: res.uid,
          authUid: res.uid
        });
      }

      let deletedStaleCount = 0;
      if (replaceEntireRoster && provisionedEmpDocIds.size > 0) {
        const [empSnap, userSnap] = await Promise.all([
          getDocs(collection(db, COLLECTIONS.EMPLOYEES)),
          getDocs(collection(db, COLLECTIONS.USERS))
        ]);

        const deletePromises: Promise<void>[] = [];
        empSnap.forEach((docSnap) => {
          if (!provisionedEmpDocIds.has(docSnap.id)) {
            deletePromises.push(deleteDoc(doc(db, COLLECTIONS.EMPLOYEES, docSnap.id)));
            deletePromises.push(deleteDoc(doc(db, COLLECTIONS.STAFF_DIRECTORY, docSnap.id)).catch(() => {}));
            deletedStaleCount++;
          }
        });
        userSnap.forEach((docSnap) => {
          if (!provisionedUserUids.has(docSnap.id)) {
            deletePromises.push(deleteDoc(doc(db, COLLECTIONS.USERS, docSnap.id)));
          }
        });

        if (deletePromises.length > 0) {
          await Promise.all(deletePromises);
        }
      }

      if (setUsers) {
        if (replaceEntireRoster) {
          setUsers(provisionedRecords);
        } else {
          setUsers((prev) => {
            const importedEmails = new Set(
              provisionedRecords.map((r) => String(r.email || '').toLowerCase()).filter(Boolean)
            );
            const importedIds = new Set(
              provisionedRecords.map((r) => String(r.empId || r.id || '').toUpperCase()).filter(Boolean)
            );
            const remaining = prev.filter((u) => {
              const uId = String(u.empId || u.employeeId || u.id || '').toUpperCase();
              const uEmail = String(u.email || '').toLowerCase();
              return !importedIds.has(uId) && (!uEmail || !importedEmails.has(uEmail));
            });
            return [...provisionedRecords, ...remaining];
          });
        }
      }

      await logAuditEvent({
        action: 'EMPLOYEE_ROSTER_BULK_IMPORTED',
        actor: currentEmail,
        details: {
          count: provisionedRecords.length,
          replaceEntireRoster,
          deletedStaleCount
        }
      });

      const syncNote = replaceEntireRoster && deletedStaleCount > 0
        ? ` Removed ${deletedStaleCount} stale/duplicate record(s) to match Excel 1:1.`
        : '';
      showToast(`Successfully imported ${provisionedRecords.length} staff records!${syncNote}`, 'success');
      setIsImportModalOpen(false);
      setImportedRows([]);
      setReplaceEntireRoster(false);
    } catch (err: any) {
      console.error('Error importing roster:', err);
      showToast(err.message || 'Bulk import failed.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  // Deduplication Sweep
  const handleCleanDuplicateRecords = () => {
    const seenEmails = new Set<string>();
    const seenPans = new Set<string>();
    let duplicatesFound = 0;

    normalizedEmployees.forEach((emp) => {
      const email = emp.email?.toLowerCase().trim();
      const pan = emp.pan?.toUpperCase().trim();
      if (email && seenEmails.has(email)) duplicatesFound++;
      else if (email) seenEmails.add(email);

      if (pan && seenPans.has(pan)) duplicatesFound++;
      else if (pan) seenPans.add(pan);
    });

    if (duplicatesFound === 0) {
      showToast('Integrity check passed! Zero duplicate staff records detected.', 'success');
    } else {
      showToast(`Detected ${duplicatesFound} redundant records matching duplicate Email or PAN.`, 'info');
    }
  };

  // Export to Excel
  const handleExportToExcel = () => {
    if (filteredEmployees.length === 0) return;

    const data = filteredEmployees.map((e) => ({
      'Employee ID': e.empId,
      'Full Name': e.name,
      'Official Work Email': cleanSpreadsheetText(e.email),
      'Personal Email Address': cleanSpreadsheetText(e.personalEmailAddress),
      'Mobile': cleanSpreadsheetText(e.mobile),
      'Role': cleanSpreadsheetText(e.role),
      'Department': cleanSpreadsheetText(e.department),
      'Designation': cleanSpreadsheetText(e.designation),
      'Basic Monthly Pay': isZeroOrPositive(e.basic) ? Number(e.basic) : 0,
      'Date of Joining (YYYY-MM-DD)': parseSpreadsheetDateToIso(e.rawDateOfJoining || e.dateOfJoining || e.doj),
      'Date of Birth (YYYY-MM-DD)': parseSpreadsheetDateToIso(e.rawDateOfBirth || e.dateOfBirth || e.dob),
      'Bank Name': cleanSpreadsheetText(e.bankName),
      'Account Number': cleanSpreadsheetText(e.accountNumber),
      'IFSC Code': cleanSpreadsheetText(e.ifscCode),
      'PAN Card Number': cleanSpreadsheetText(e.pan),
      'Aadhaar Card Number': cleanSpreadsheetText(e.aadhaarCardNumber),
      'House Address': cleanSpreadsheetText(e.houseAddress),
      'Status': e.status || 'active'
    }));

    const ws = XLSX.utils.json_to_sheet(data);
    formatExcelStringColumns(ws, ['Account Number', 'Aadhaar Card Number', 'Mobile']);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Solarithm Staff Roster');
    XLSX.writeFile(wb, `Solarithm_Workforce_Roster_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  // Open Payslip Generator
  const handleOpenPayslip = (emp: AdminEmployee) => {
    setPayslipEmployee(emp);
    setWorkingDays(30);
    setDaysPresent(26);
    setPaidLeaves(2);
    setUnpaidLeaves(2);
    setSpecialAllowance(3000);
    setBonusAmount(0);
    setCustomPfDeduction(null);
    setCustomPtDeduction(200);
    setCustomTdsDeduction(0);
    setIsPayslipModalOpen(true);
  };

  // Computations for Payslip
  const payslipCalculations = useMemo(() => {
    if (!payslipEmployee) return null;
    const basic = Number(payslipEmployee.basic) || 0;
    const effectiveDays = Math.min(workingDays, daysPresent + paidLeaves);
    const proRatedBasic = workingDays > 0 ? Math.round((basic * effectiveDays) / workingDays) : basic;
    const hra = Math.round(proRatedBasic * 0.4); // 40% HRA standard
    const grossEarnings = proRatedBasic + hra + specialAllowance + bonusAmount;

    // Deductions
    const pf = customPfDeduction !== null ? customPfDeduction : Math.min(1800, Math.round(proRatedBasic * 0.12));
    const pt = customPtDeduction;
    const tds = customTdsDeduction;
    const totalDeductions = pf + pt + tds;
    const netPayable = Math.max(0, grossEarnings - totalDeductions);

    return {
      basic,
      effectiveDays,
      proRatedBasic,
      hra,
      specialAllowance,
      bonusAmount,
      grossEarnings,
      pf,
      pt,
      tds,
      totalDeductions,
      netPayable
    };
  }, [
    payslipEmployee,
    workingDays,
    daysPresent,
    paidLeaves,
    specialAllowance,
    bonusAmount,
    customPfDeduction,
    customPtDeduction,
    customTdsDeduction
  ]);

  return (
    <div className="space-y-6">
      {/* Toast Banner */}
      {toastMessage && (
        <div
          className={`p-3.5 rounded-xl text-sm flex items-center space-x-2.5 transition-all shadow-xl ${
            toastMessage.type === 'error'
              ? 'bg-rose-950/80 border border-rose-800 text-rose-300'
              : toastMessage.type === 'info'
              ? 'bg-blue-950/80 border border-blue-800 text-blue-300'
              : 'bg-emerald-950/80 border border-emerald-800 text-emerald-300'
          }`}
        >
          {toastMessage.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* Control Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 rounded-2xl bg-white dark:bg-[#161616] border border-gray-200 dark:border-[#262626]">
        <div>
          <h3 className="text-lg font-bold text-gray-900 dark:text-white tracking-wide">
            Employee Directory & KYC Compliance HRMS
          </h3>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
            Full personnel ledger, dual-collection atomic sync, automated payslip generator, and roster ingestion
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Deduplication Clean Button */}
          <button
            onClick={handleCleanDuplicateRecords}
            className="flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-[#202020] hover:bg-gray-200 dark:hover:bg-[#282828] border border-gray-300 dark:border-[#333333] transition-colors"
          >
            <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
            <span>Audit Duplicates</span>
          </button>

          {/* Hidden File Input for Ingestion */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            accept=".xlsx,.xls,.csv,.json"
            className="hidden"
          />

          {/* Import Roster Button */}
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-cyan-600 dark:text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>Import Roster</span>
          </button>

          {/* Export Roster Button */}
          <button
            onClick={handleExportToExcel}
            className="flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Export Excel</span>
          </button>

          {/* Add Employee CTA */}
          <button
            onClick={handleOpenAddModal}
            className="flex items-center space-x-1.5 px-4 py-2.5 rounded-xl text-sm font-bold text-black bg-[#D4AF37] hover:bg-[#E5C158] transition-all shadow-md shadow-[#D4AF37]/20"
          >
            <Plus className="w-4 h-4" />
            <span>Add Employee</span>
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="p-4 rounded-xl bg-white dark:bg-[#161616] border border-gray-200 dark:border-[#242424] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Search */}
        <div className="relative">
          <Search className="w-4 h-4 text-gray-400 dark:text-gray-500 absolute left-3 top-3" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by name, ID, email, PAN, Aadhaar..."
            className="w-full bg-gray-50 dark:bg-[#1F1F1F] border border-gray-200 dark:border-[#333333] rounded-lg pl-9 pr-3 py-2 text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>

        {/* Department Filter */}
        <div>
          <SearchableSelect
            compact
            value={departmentFilter}
            onChange={setDepartmentFilter}
            options={[
              { value: 'all', label: 'Department: All Units' },
              ...departmentsList.map((d) => ({
                value: d.name,
                label: `${d.name} (${d.code})`
              }))
            ]}
            placeholder="Department: All Units"
            searchPlaceholder="Search department..."
          />
        </div>

        {/* Role Filter */}
        <div>
          <SearchableSelect
            compact
            value={roleFilter}
            onChange={setRoleFilter}
            options={[
              { value: 'all', label: 'System Role: All Roles' },
              ...ALL_ROLES_CATALOG.map((r) => ({
                value: r.id,
                label: r.label
              }))
            ]}
            placeholder="System Role: All Roles"
            searchPlaceholder="Search role..."
          />
        </div>

        {/* Status Filter */}
        <div>
          <SearchableSelect
            compact
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'all', label: 'Status: All' },
              { value: 'active', label: 'Active Staff' },
              { value: 'inactive', label: 'Inactive' },
              { value: 'on_leave', label: 'On Leave' }
            ]}
            placeholder="Status: All"
            searchPlaceholder="Search status..."
          />
        </div>
      </div>

      {/* Main Personnel Table */}
      <div className="bg-white dark:bg-[#141414] border border-gray-200 dark:border-[#242424] rounded-2xl overflow-hidden shadow-2xl">
        <div className="responsive-table-container w-full">
          <table className="w-full text-left text-sm border-collapse min-w-[1050px]">
            <thead>
              <tr className="bg-gray-50 dark:bg-[#1C1C1C] border-b border-gray-200 dark:border-[#2A2A2A] text-gray-600 dark:text-gray-400 text-xs uppercase tracking-wider select-none">
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[115px]">Emp ID</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[190px]">Name & Designation</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[210px]">Work / Personal Email</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[180px]">Department & Role</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[175px]">KYC (PAN & Aadhaar)</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[145px]">Dates (DOJ / DOB)</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[120px]">Basic Pay</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[175px]">Bank Details</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap min-w-[95px]">Status</th>
                <th className="py-3.5 px-4 font-semibold whitespace-nowrap text-right min-w-[130px]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-[#202020]">
              {isLoading && normalizedEmployees.length === 0 ? (
                <TableSkeleton asTableRows rows={6} cols={10} />
              ) : filteredEmployees.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-gray-500">
                    <Users className="w-10 h-10 mx-auto mb-2 text-gray-400 dark:text-gray-600" />
                    <p className="text-sm font-medium">No personnel found matching current filters.</p>
                  </td>
                </tr>
              ) : (
                filteredEmployees.map((emp) => {
                  const isBankRevealed = revealedBankIds.has(emp.id);
                  const isKycRevealed = revealedKycIds.has(emp.id);

                  return (
                    <tr key={emp.id} className="hover:bg-gray-50 dark:hover:bg-[#1A1A1A] transition-colors">
                      {/* Emp ID */}
                      <td className="py-3.5 px-4">
                        <span className="tabular-nums font-bold text-xs text-[#D4AF37] bg-gray-100 dark:bg-[#222222] px-2.5 py-1 rounded border border-gray-200 dark:border-[#333333]">
                          {emp.empId}
                        </span>
                      </td>

                      {/* Name & Designation */}
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-gray-900 dark:text-white text-sm tracking-wide">{emp.name}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1.5 mt-0.5">
                          <Briefcase className="w-3.5 h-3.5 text-gray-400 dark:text-gray-500 shrink-0" />
                          <span>{emp.designation}</span>
                        </div>
                      </td>

                      {/* Work / Personal Email */}
                      <td className="py-3.5 px-4">
                        <div className="text-sm text-gray-800 dark:text-gray-200 truncate max-w-[210px]" title={emp.email}>
                          {emp.email}
                        </div>
                        {emp.personalEmailAddress && (
                          <div className="text-xs text-gray-500 truncate max-w-[210px]" title={emp.personalEmailAddress}>
                            {emp.personalEmailAddress}
                          </div>
                        )}
                        {emp.mobile && (
                          <div className="text-xs text-gray-500 dark:text-gray-400 tabular-nums mt-0.5">
                            {emp.mobile}
                          </div>
                        )}
                      </td>

                      {/* Department & Role */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[180px]">
                        <div className="font-medium text-gray-800 dark:text-gray-200 text-sm">{emp.department}</div>
                        <span className="inline-block mt-1 text-xs font-semibold px-2.5 py-0.5 rounded bg-gray-100 dark:bg-[#242424] text-cyan-600 dark:text-cyan-300 border border-cyan-500/20 dark:border-cyan-800/30">
                          {emp.role || 'designer'}
                        </span>
                      </td>

                      {/* KYC (PAN & Aadhaar) */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[175px]">
                        <div className="space-y-1">
                          <div className="flex items-center space-x-1.5">
                            <span className="text-xs text-gray-500">PAN:</span>
                            <span className="tabular-nums text-sm text-gray-800 dark:text-gray-200">
                              {emp.pan
                                ? isKycRevealed
                                  ? emp.pan
                                  : `${emp.pan.slice(0, 3)}••••${emp.pan.slice(-2)}`
                                : '—'}
                            </span>
                            {emp.pan && (
                              <button
                                onClick={() => {
                                  setRevealedKycIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(emp.id)) next.delete(emp.id);
                                    else next.add(emp.id);
                                    return next;
                                  });
                                }}
                                className="text-gray-500 hover:text-white"
                                title="Toggle KYC Visibility"
                              >
                                {isKycRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center space-x-1.5">
                            <span className="text-xs text-gray-500">UID:</span>
                            <span className="tabular-nums text-xs text-gray-400">
                              {emp.aadhaarCardNumber
                                ? isKycRevealed
                                  ? emp.aadhaarCardNumber
                                  : `•••• •••• ${emp.aadhaarCardNumber.slice(-4)}`
                                : '—'}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Dates (DOJ / DOB) */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[145px]">
                        <div className="space-y-0.5 text-sm">
                          <div className="text-gray-700 dark:text-gray-300">
                            <span className="text-gray-400 dark:text-gray-500 text-xs">DOJ: </span>
                            <span className="tabular-nums">{formatSafeTableDate(emp.dateOfJoining, '—')}</span>
                          </div>
                          {emp.dateOfBirth && emp.dateOfBirth !== '—' && emp.dateOfBirth !== '[object Object]' && (
                            <div className="text-gray-500 dark:text-gray-400 text-xs">
                              <span className="text-gray-400 dark:text-gray-500">DOB: </span>
                              <span className="tabular-nums">{formatSafeTableDate(emp.dateOfBirth, '')}</span>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Basic Pay */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[120px] tabular-nums font-bold text-sm text-emerald-600 dark:text-emerald-400">
                        {emp.basic ? `₹${emp.basic.toLocaleString('en-IN')}` : '—'}
                      </td>

                      {/* Bank Details */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[175px]">
                        {emp.bankName ? (
                          <div className="space-y-0.5">
                            <div className="text-sm font-semibold text-gray-800 dark:text-gray-300">{emp.bankName}</div>
                            <div className="flex items-center space-x-1.5 tabular-nums text-xs text-gray-500 dark:text-gray-400">
                              <span>
                                {isBankRevealed
                                  ? emp.accountNumber
                                  : `•••• ${emp.accountNumber ? emp.accountNumber.slice(-4) : '—'}`}
                              </span>
                              <button
                                onClick={() => {
                                  setRevealedBankIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(emp.id)) next.delete(emp.id);
                                    else next.add(emp.id);
                                    return next;
                                  });
                                }}
                                className="text-gray-400 hover:text-gray-900 dark:hover:text-white"
                                title="Toggle Bank Visibility"
                              >
                                {isBankRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                            {emp.ifscCode && (
                              <div className="tabular-nums text-xs text-gray-400 dark:text-gray-500">{emp.ifscCode}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-gray-400 dark:text-gray-600">—</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 whitespace-nowrap min-w-[95px]">
                        {emp.status === 'active' || emp.active !== false ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-green-500/10 text-green-600 dark:text-green-400 border border-green-500/20">
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-gray-500/10 text-gray-400 border border-gray-500/20">
                            Inactive
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end space-x-1.5">
                          {/* Generate Payslip */}
                          <button
                            onClick={() => handleOpenPayslip(emp)}
                            title="Generate A4 Payslip"
                            className="p-2 rounded-lg text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10 transition-colors"
                          >
                            <FileText className="w-4 h-4" />
                          </button>

                          {/* Request Password Reset */}
                          <button
                            onClick={() => handleRequestPasswordReset(emp)}
                            title="Request Password Reset Approval"
                            className="p-2 rounded-lg text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 transition-colors"
                          >
                            <KeyRound className="w-4 h-4" />
                          </button>

                          {/* Edit Employee */}
                          <button
                            onClick={() => handleOpenEditModal(emp)}
                            title="Edit Personnel Record"
                            className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-[#252525] transition-colors"
                          >
                            <Edit className="w-4 h-4" />
                          </button>

                          {/* Delete Employee */}
                          <button
                            onClick={() => handleOpenDeleteModal(emp)}
                            title="Delete & Transfer Employee Records"
                            className="p-2 rounded-lg text-gray-500 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: ADD / EDIT EMPLOYEE MODAL WITH DEPARTMENT-TO-ROLE GATEKEEPING */}
      {isAddEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md">
          <div className="relative w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden bg-[#141414] border border-[#2E2E2E] rounded-2xl shadow-2xl">
            <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[#242424] bg-[#181818]">
              <div className="flex items-center space-x-2.5">
                <Users className="w-5 h-5 text-[#D4AF37]" />
                <h3 className="text-lg font-bold text-white tracking-wide">
                  {editingEmployee ? `Edit Personnel: ${editingEmployee.name}` : 'Provision New Staff Member'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAddEditModalOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-[#242424] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployee} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
                {modalError && (
                  <div className="p-3 bg-red-950/60 border border-red-800/60 rounded-xl flex items-center space-x-2.5 text-red-300 text-sm">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                    <span>{modalError}</span>
                  </div>
                )}
              {/* SECTION 1: Personal & Identification */}
              <div>
                <h4 className="text-xs font-bold text-[#D4AF37] uppercase tracking-wider mb-3">
                  1. Identification & Official Assignment
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Employee ID <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.empId}
                      onChange={(e) => setFormData((prev) => ({ ...prev, empId: e.target.value }))}
                      placeholder="SDM-EMP-001"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums font-bold text-[#D4AF37] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Full Legal Name <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.name}
                      onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
                      placeholder="e.g. Ramesh Patel"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Official Work Email <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="email"
                      required
                      value={formData.email}
                      onChange={(e) => setFormData((prev) => ({ ...prev, email: e.target.value }))}
                      placeholder="ramesh.patel@solarithmdesign.com"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  {/* Department & Role Dynamic Gatekeeping */}
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Department Assignment <span className="text-red-400">*</span>
                    </label>
                    <SearchableSelect
                      value={formData.department}
                      onChange={(val) => setFormData((prev) => ({ ...prev, department: val }))}
                      options={[
                        ...departmentsList.map((d) => ({
                          value: d.name,
                          label: `${d.name} (${d.code})`
                        })),
                        ...(formData.department &&
                        !departmentsList.some(
                          (d) =>
                            d.name.toLowerCase().trim() === formData.department.toLowerCase().trim()
                        )
                          ? [{ value: formData.department, label: formData.department }]
                          : [])
                      ]}
                      placeholder="Select department..."
                      searchPlaceholder="Search department..."
                      triggerClassName="!bg-[#1F1F1F] !border-[#333333] !text-white"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Assigned System Role (Gated by Dept)
                    </label>
                    <SearchableSelect
                      value={formData.role}
                      onChange={(val) => setFormData((prev) => ({ ...prev, role: val }))}
                      options={activeAvailableRoles.map((r) => ({
                        value: r.id,
                        label: r.label
                      }))}
                      placeholder="Select system role..."
                      searchPlaceholder="Search role..."
                      triggerClassName="!bg-[#1F1F1F] !border-[#D4AF37]/50 !text-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Job Designation
                    </label>
                    <input
                      type="text"
                      value={formData.designation}
                      onChange={(e) => setFormData((prev) => ({ ...prev, designation: e.target.value }))}
                      placeholder="e.g. Senior Solar Engineer"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 2: KYC & Compliance */}
              <div className="pt-4 border-t border-[#242424]">
                <h4 className="text-xs font-bold text-[#D4AF37] uppercase tracking-wider mb-3">
                  2. KYC & Compliance Mandates
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      PAN Card Number (10 Chars)
                    </label>
                    <input
                      type="text"
                      maxLength={10}
                      value={formData.pan}
                      onChange={(e) => setFormData((prev) => ({ ...prev, pan: e.target.value.toUpperCase() }))}
                      placeholder="ABCDE1234F"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums uppercase text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Aadhaar Card (12 Digits)
                    </label>
                    <input
                      type="text"
                      maxLength={12}
                      value={formData.aadhaarCardNumber}
                      onChange={(e) =>
                        setFormData((prev) => ({ ...prev, aadhaarCardNumber: e.target.value.replace(/\D/g, '') }))
                      }
                      placeholder="123456789012"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Personal Email Address
                    </label>
                    <input
                      type="email"
                      value={formData.personalEmailAddress}
                      onChange={(e) => setFormData((prev) => ({ ...prev, personalEmailAddress: e.target.value }))}
                      placeholder="personal@gmail.com"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Phone / Mobile
                    </label>
                    <input
                      type="text"
                      value={formData.mobile}
                      onChange={(e) => setFormData((prev) => ({ ...prev, mobile: e.target.value }))}
                      placeholder="+91 98765 43210"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Permanent House Address
                    </label>
                    <input
                      type="text"
                      value={formData.houseAddress}
                      onChange={(e) => setFormData((prev) => ({ ...prev, houseAddress: e.target.value }))}
                      placeholder="House No, Street, City, State, PIN"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 3: Payroll & Banking Details */}
              <div className="pt-4 border-t border-[#242424]">
                <h4 className="text-xs font-bold text-[#D4AF37] uppercase tracking-wider mb-3">
                  3. Payroll & Banking Details
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Basic Monthly Pay (₹)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={formData.basic}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setFormData((prev) => ({
                          ...prev,
                          basic: raw === '' ? 0 : isZeroOrPositive(raw) ? Number(raw) : 0
                        }));
                      }}
                      placeholder="0"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums font-bold text-green-400 focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">Bank Name</label>
                    <SearchableSelect
                      value={formData.bankName}
                      onChange={(val) => setFormData((prev) => ({ ...prev, bankName: val }))}
                      clearable
                      options={Array.from(
                        new Set([...BANK_PRESETS, ...(formData.bankName ? [formData.bankName] : [])])
                      ).map((b) => ({
                        value: b,
                        label: b
                      }))}
                      placeholder="Select bank..."
                      searchPlaceholder="Search bank..."
                      triggerClassName="!bg-[#1F1F1F] !border-[#333333] !text-white"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">Account Number</label>
                    <input
                      type="text"
                      value={formData.accountNumber}
                      onChange={(e) => setFormData((prev) => ({ ...prev, accountNumber: e.target.value }))}
                      placeholder="e.g. 5010023456789"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">IFSC Code</label>
                    <input
                      type="text"
                      maxLength={11}
                      value={formData.ifscCode}
                      onChange={(e) => setFormData((prev) => ({ ...prev, ifscCode: e.target.value.toUpperCase() }))}
                      placeholder="HDFC0001234"
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm tabular-nums uppercase text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 4: Dates & Key Milestones */}
              <div className="pt-4 border-t border-[#242424]">
                <h4 className="text-xs font-bold text-[#D4AF37] uppercase tracking-wider mb-3">
                  4. Dates & Employment Milestones
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Date of Joining (DOJ)
                    </label>
                    <input
                      type="date"
                      value={formData.dateOfJoining}
                      onChange={(e) => setFormData((prev) => ({ ...prev, dateOfJoining: e.target.value }))}
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                      Date of Birth (DOB)
                    </label>
                    <input
                      type="date"
                      value={formData.dateOfBirth}
                      onChange={(e) => setFormData((prev) => ({ ...prev, dateOfBirth: e.target.value }))}
                      className="w-full bg-[#1F1F1F] border border-[#333333] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>
                </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="shrink-0 px-5 py-3.5 border-t border-[#242424] bg-[#181818] flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setIsAddEditModalOpen(false)}
                  disabled={isSaving}
                  className="px-4 py-2.5 rounded-xl text-sm font-semibold text-gray-300 bg-[#222222] hover:bg-[#2C2C2C]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="flex items-center space-x-2 px-5 py-2.5 rounded-xl text-sm font-bold text-black bg-[#D4AF37] hover:bg-[#E5C158] transition-all shadow-md shadow-[#D4AF37]/20 disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{editingEmployee ? 'Update Personnel' : 'Provision Staff'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: A4 PRINTABLE PAYSLIP GENERATOR */}
      {isPayslipModalOpen && payslipEmployee && payslipCalculations && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md overflow-y-auto">
          <div className="relative w-full max-w-4xl bg-[#141414] border border-[#2E2E2E] rounded-2xl shadow-2xl overflow-hidden my-8">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#242424] bg-[#1A1A1A] print:hidden">
              <div className="flex items-center space-x-2.5">
                <Printer className="w-5 h-5 text-[#D4AF37]" />
                <h3 className="text-base font-bold text-white tracking-wide">
                  Official Salary Slip Generator: {payslipEmployee.name}
                </h3>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => window.print()}
                  className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-black bg-[#D4AF37] hover:bg-[#E5C158] transition-all"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print / Save PDF</span>
                </button>
                <button
                  onClick={() => setIsPayslipModalOpen(false)}
                  className="p-1.5 text-gray-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Attendance & Adjustment Controls */}
            <div className="p-4 bg-[#181818] border-b border-[#242424] grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm print:hidden">
              <div>
                <label className="block text-xs text-gray-400 mb-1">Month & Year</label>
                <div className="flex gap-1">
                  <SearchableSelect
                    compact
                    className="flex-1"
                    value={payslipMonth}
                    onChange={setPayslipMonth}
                    options={[
                      'January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'
                    ].map((m) => ({ value: m, label: m }))}
                    placeholder="Month..."
                    searchPlaceholder="Search month..."
                    triggerClassName="!bg-[#202020] !border-[#333333] !text-white !rounded"
                  />
                  <input
                    type="number"
                    value={payslipYear}
                    onChange={(e) => setPayslipYear(Number(e.target.value) || 2026)}
                    className="w-20 bg-[#202020] border border-[#333333] rounded px-2 py-1 text-white tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-gray-400 mb-1">Days Present / Paid</label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    value={daysPresent}
                    onChange={(e) => setDaysPresent(Number(e.target.value) || 0)}
                    className="w-full bg-[#202020] border border-[#333333] rounded px-2 py-1 text-white tabular-nums"
                    title="Days Present"
                  />
                  <input
                    type="number"
                    value={paidLeaves}
                    onChange={(e) => setPaidLeaves(Number(e.target.value) || 0)}
                    className="w-full bg-[#202020] border border-[#333333] rounded px-2 py-1 text-white tabular-nums"
                    title="Paid Leaves"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-gray-400 mb-1">Bonus / Performance (₹)</label>
                <input
                  type="number"
                  value={bonusAmount}
                  onChange={(e) => setBonusAmount(Number(e.target.value) || 0)}
                  className="w-full bg-[#202020] border border-[#333333] rounded px-2 py-1 text-green-400 tabular-nums font-bold"
                />
              </div>

              <div>
                <label className="block text-xs text-gray-400 mb-1">TDS / Income Tax (₹)</label>
                <input
                  type="number"
                  value={customTdsDeduction}
                  onChange={(e) => setCustomTdsDeduction(Number(e.target.value) || 0)}
                  className="w-full bg-[#202020] border border-[#333333] rounded px-2 py-1 text-rose-400 tabular-nums"
                />
              </div>
            </div>

            {/* A4 PRINTABLE DOCUMENT BODY */}
            <div id="printable-payslip" className="p-8 bg-white text-gray-900 font-sans space-y-6">
              {/* Slip Header */}
              <div className="flex items-start justify-between border-b-2 border-gray-900 pb-4">
                <div>
                  <h1 className="text-xl font-black text-gray-950 tracking-wider uppercase">
                    {companySettings?.companyName || 'Solarithm Design And Engineering'}
                  </h1>
                  <p className="text-xs text-gray-600 mt-0.5">
                    {companySettings?.address || 'Surat, Gujarat, India'}
                  </p>
                  <p className="text-[11px] text-gray-500 font-mono">
                    {[
                      companySettings?.gstin ? `GSTIN: ${companySettings.gstin}` : '',
                      companySettings?.cin ? `CIN: ${companySettings.cin}` : ''
                    ].filter(Boolean).join(' | ') || (companySettings?.phone ? `Phone: ${companySettings.phone}` : '')}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold uppercase tracking-widest text-[#D4AF37] bg-black px-2.5 py-1 rounded">
                    Payslip
                  </span>
                  <p className="text-xs font-bold text-gray-900 mt-1">
                    {payslipMonth} {payslipYear}
                  </p>
                </div>
              </div>

              {/* Employee & Bank Matrix */}
              <div className="grid grid-cols-2 gap-4 text-xs bg-gray-50 p-4 rounded-lg border border-gray-200">
                <div className="space-y-1.5">
                  <div>
                    <span className="text-gray-500 font-medium">Employee Name: </span>
                    <span className="font-bold text-gray-900">{payslipEmployee.name}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">Employee ID: </span>
                    <span className="font-mono font-bold text-gray-900">{payslipEmployee.empId}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">Department: </span>
                    <span className="text-gray-900">{payslipEmployee.department}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">Designation: </span>
                    <span className="text-gray-900">{payslipEmployee.designation}</span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div>
                    <span className="text-gray-500 font-medium">Bank Name: </span>
                    <span className="text-gray-900">{payslipEmployee.bankName || 'N/A'}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">Account No: </span>
                    <span className="font-mono text-gray-900">{payslipEmployee.accountNumber || 'N/A'}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">PAN Card: </span>
                    <span className="font-mono text-gray-900">{payslipEmployee.pan || 'N/A'}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 font-medium">Days Payable: </span>
                    <span className="font-bold text-gray-900">
                      {payslipCalculations.effectiveDays} / {workingDays} Days
                    </span>
                  </div>
                </div>
              </div>

              {/* Earnings & Deductions Table */}
              <div className="border border-gray-300 rounded-lg overflow-hidden text-xs">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-gray-100 border-b border-gray-300 font-bold text-gray-800">
                      <th className="py-2.5 px-4 w-1/2">Earnings</th>
                      <th className="py-2.5 px-4 text-right">Amount (₹)</th>
                      <th className="py-2.5 px-4 w-1/2 border-l border-gray-300">Deductions</th>
                      <th className="py-2.5 px-4 text-right">Amount (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    <tr>
                      <td className="py-2 px-4">Basic Pay (Pro-rated)</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.proRatedBasic.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2 px-4 border-l border-gray-300">Provident Fund (PF)</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.pf.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-4">House Rent Allowance (HRA)</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.hra.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2 px-4 border-l border-gray-300">Professional Tax (PT)</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.pt.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-4">Special Allowance</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.specialAllowance.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2 px-4 border-l border-gray-300">TDS / Withholding Tax</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.tds.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-4 font-semibold">Bonus / Performance Incentive</td>
                      <td className="py-2 px-4 text-right font-mono">
                        {payslipCalculations.bonusAmount.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2 px-4 border-l border-gray-300 text-gray-400">—</td>
                      <td className="py-2 px-4 text-right font-mono text-gray-400">0</td>
                    </tr>
                    <tr className="bg-gray-50 font-bold border-t border-gray-300">
                      <td className="py-2.5 px-4 text-gray-900">Gross Earnings</td>
                      <td className="py-2.5 px-4 text-right font-mono text-gray-900">
                        ₹{payslipCalculations.grossEarnings.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2.5 px-4 border-l border-gray-300 text-gray-900">Total Deductions</td>
                      <td className="py-2.5 px-4 text-right font-mono text-rose-600">
                        ₹{payslipCalculations.totalDeductions.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Net Payable Banner */}
              <div className="p-4 bg-gray-900 text-white rounded-lg flex items-center justify-between">
                <div>
                  <span className="text-xs uppercase tracking-wider text-gray-400 block font-semibold">
                    Net Payable Salary
                  </span>
                  <span className="text-xs text-gray-300">Disbursed via Direct Bank Transfer</span>
                </div>
                <div className="text-right">
                  <span className="text-xl font-mono font-black text-[#D4AF37]">
                    ₹{payslipCalculations.netPayable.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              {/* Signatures */}
              <div className="pt-10 flex justify-between text-xs text-gray-600">
                <div className="border-t border-gray-400 pt-1.5 w-44 text-center">
                  Employee Signature
                </div>
                <div className="border-t border-gray-400 pt-1.5 w-44 text-center font-bold text-gray-900">
                  Authorized Signatory (HR)
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: INGESTION PREVIEW MODAL */}
      {isImportModalOpen && (() => {
        const importedEmailSet = new Set(importedRows.map((r) => String(r.email || '').toLowerCase()).filter(Boolean));
        const importedIdSet = new Set(importedRows.map((r) => String(r.empId || '').toUpperCase()).filter(Boolean));
        const staleCount = normalizedEmployees.filter((emp) => {
          const empIdUpper = String(emp.empId || '').toUpperCase();
          const emailLower = String(emp.email || '').toLowerCase();
          return !importedIdSet.has(empIdUpper) && (!emailLower || !importedEmailSet.has(emailLower));
        }).length;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md">
            <div className="relative w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden bg-[#141414] border border-[#2E2E2E] rounded-2xl shadow-2xl">
              <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[#242424]">
                <div className="flex items-center space-x-2.5">
                  <FileSpreadsheet className="w-5 h-5 text-cyan-400" />
                  <h3 className="text-base font-bold text-white">Preview Roster Ingestion ({importedRows.length} Rows)</h3>
                </div>
                <button
                  onClick={() => {
                    setIsImportModalOpen(false);
                    setReplaceEntireRoster(false);
                  }}
                  className="text-gray-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
                <p className="text-sm text-gray-400">
                  Review mapped staff records before committing atomic writes to Firestore. Existing duplicates sharing the same work/personal email are automatically merged into the canonical Employee ID.
                </p>

                <label className="flex items-start space-x-3 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceEntireRoster}
                    onChange={(e) => setReplaceEntireRoster(e.target.checked)}
                    className="mt-1 rounded border-amber-500/50 bg-[#1A1A1A] text-[#D4AF37] focus:ring-[#D4AF37]"
                  />
                  <div className="text-sm">
                    <div className="font-bold text-amber-300">
                      Replace Entire Roster (Sync with Excel)
                    </div>
                    <p className="text-gray-300 mt-0.5">
                      Remove any existing staff records in Firestore that are NOT in this Excel file
                      {staleCount > 0 ? ` (${staleCount} unlinked/stale record(s) currently outside this sheet)` : ''}, so Firestore matches your master roster 1:1.
                    </p>
                  </div>
                </label>

                <div className="overflow-x-auto border border-[#262626] rounded-xl">
                  <table className="w-full text-left text-sm border-collapse">
                    <thead>
                      <tr className="bg-[#1C1C1C] text-gray-400 text-xs uppercase tracking-wider border-b border-[#262626]">
                        <th className="py-3.5 px-4">Emp ID</th>
                        <th className="py-3.5 px-4">Name</th>
                        <th className="py-3.5 px-4">Official Work Email</th>
                        <th className="py-3.5 px-4">Role</th>
                        <th className="py-3.5 px-4">Department</th>
                        <th className="py-3.5 px-4">Basic</th>
                        <th className="py-3.5 px-4">DOJ</th>
                        <th className="py-3.5 px-4">DOB</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#222222] text-gray-300">
                      {importedRows.map((r, i) => (
                        <tr key={i} className="hover:bg-[#1A1A1A]">
                          <td className="py-3.5 px-4 tabular-nums font-semibold text-[#D4AF37] whitespace-nowrap">{r.empId}</td>
                          <td className="py-3.5 px-4 font-semibold text-white whitespace-nowrap">{r.name}</td>
                          <td className="py-3.5 px-4 whitespace-nowrap">{r.email || '—'}</td>
                          <td className="py-3.5 px-4 whitespace-nowrap">{r.role}</td>
                          <td className="py-3.5 px-4 whitespace-nowrap">{r.department}</td>
                          <td className="py-3.5 px-4 tabular-nums whitespace-nowrap">₹{r.basic}</td>
                          <td className="py-3.5 px-4 tabular-nums whitespace-nowrap">{r.dateOfJoining || '—'}</td>
                          <td className="py-3.5 px-4 tabular-nums whitespace-nowrap">{r.dateOfBirth || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="shrink-0 flex items-center justify-end space-x-3 px-5 py-3.5 border-t border-[#242424] bg-[#181818]">
                <button
                  type="button"
                  onClick={() => {
                    setIsImportModalOpen(false);
                    setReplaceEntireRoster(false);
                  }}
                  className="px-4 py-2.5 rounded-xl text-sm font-semibold text-gray-300 bg-[#222222] hover:bg-[#2C2C2C]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={handleExecuteImport}
                  className="flex items-center space-x-2 px-5 py-2.5 rounded-xl text-sm font-bold text-black bg-[#D4AF37] hover:bg-[#E5C158] transition-all disabled:opacity-50"
                >
                  {isImporting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {replaceEntireRoster ? `Sync & Replace (${importedRows.length} Records)` : `Commit ${importedRows.length} Records`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL 4: DELETE & TRANSFER CONFIRMATION MODAL */}
      {isDeleteModalOpen && employeeToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md">
          <div className="relative w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden bg-[#141414] border border-red-500/30 rounded-2xl shadow-2xl">
            {/* Header */}
            <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-[#262626] bg-[#1A1414]">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-400">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white tracking-wide">
                    Delete & Transfer Confirmation
                  </h3>
                  <p className="text-sm text-gray-400">
                    {employeeToDelete.name} ({employeeToDelete.empId || employeeToDelete.email})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setEmployeeToDelete(null);
                  setLinkedRecords(null);
                }}
                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-[#242424] transition-colors disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
              <p className="text-sm text-gray-300 leading-relaxed">
                Deleting <span className="font-bold text-white">{employeeToDelete.name}</span> permanently removes their profile from <span className="font-semibold text-gray-200">/users</span> and <span className="font-semibold text-gray-200">/employees</span>. Any linked clients and projects below will be transferred automatically before deletion.
              </p>

              {isScanningLinks ? (
                <div className="flex flex-col items-center justify-center py-10 space-y-3 rounded-xl bg-[#1A1A1A] border border-[#282828]">
                  <Loader2 className="w-7 h-7 animate-spin text-[#D4AF37]" />
                  <p className="text-sm font-medium text-gray-300">
                    Scanning Clients and Projects linked to {employeeToDelete.name}...
                  </p>
                </div>
              ) : linkedRecords ? (
                <div className="space-y-4">
                  {/* Summary Counters */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                    <div className="p-3.5 rounded-xl bg-[#1A1A1A] border border-[#2A2A2A]">
                      <span className="text-xs font-medium text-gray-400 block">Clients to Transfer</span>
                      <span className="text-2xl font-bold text-[#D4AF37] mt-0.5 block">
                        {linkedRecords.clients.length}
                      </span>
                      <span className="text-xs text-gray-500">To {OWNER_FALLBACK_NAME}</span>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[#1A1A1A] border border-[#2A2A2A]">
                      <span className="text-xs font-medium text-gray-400 block">Projects (Sales)</span>
                      <span className="text-2xl font-bold text-cyan-400 mt-0.5 block">
                        {linkedRecords.salesProjects.length}
                      </span>
                      <span className="text-xs text-gray-500">To {OWNER_FALLBACK_NAME}</span>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[#1A1A1A] border border-[#2A2A2A]">
                      <span className="text-xs font-medium text-gray-400 block">Projects (Designer)</span>
                      <span className="text-2xl font-bold text-emerald-400 mt-0.5 block">
                        {linkedRecords.designerProjects.length}
                      </span>
                      <span className="text-xs text-gray-500">Reassignable below</span>
                    </div>
                  </div>

                  {/* No linked records state */}
                  {linkedRecords.clients.length === 0 &&
                    linkedRecords.salesProjects.length === 0 &&
                    linkedRecords.designerProjects.length === 0 && (
                      <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center space-x-3 text-sm text-emerald-300">
                        <CheckCircle2 className="w-5 h-5 shrink-0" />
                        <span>No linked clients or projects found. Only the employee account will be deleted.</span>
                      </div>
                    )}

                  {/* Clients List */}
                  {linkedRecords.clients.length > 0 && (
                    <div className="rounded-xl border border-[#2A2A2A] bg-[#181818] overflow-hidden">
                      <div className="px-4 py-2.5 bg-[#1F1F1F] border-b border-[#2A2A2A] flex items-center justify-between">
                        <span className="text-sm font-bold text-white">
                          Clients ({linkedRecords.clients.length})
                        </span>
                        <span className="text-xs text-[#D4AF37] font-medium flex items-center gap-1">
                          <ArrowRight className="w-3.5 h-3.5" />
                          {OWNER_FALLBACK_NAME}
                        </span>
                      </div>
                      <ul className="max-h-36 overflow-y-auto divide-y divide-[#242424]">
                        {linkedRecords.clients.map((c) => (
                          <li key={c.id} className="px-4 py-2.5 text-sm text-gray-200 flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{c.name}</span>
                            <span className="text-xs text-gray-500 shrink-0 tabular-nums">{c.id.slice(0, 8)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Sales Projects List */}
                  {linkedRecords.salesProjects.length > 0 && (
                    <div className="rounded-xl border border-[#2A2A2A] bg-[#181818] overflow-hidden">
                      <div className="px-4 py-2.5 bg-[#1F1F1F] border-b border-[#2A2A2A] flex items-center justify-between">
                        <span className="text-sm font-bold text-white">
                          Projects — Sales Person ({linkedRecords.salesProjects.length})
                        </span>
                        <span className="text-xs text-cyan-400 font-medium flex items-center gap-1">
                          <ArrowRight className="w-3.5 h-3.5" />
                          {OWNER_FALLBACK_NAME}
                        </span>
                      </div>
                      <ul className="max-h-36 overflow-y-auto divide-y divide-[#242424]">
                        {linkedRecords.salesProjects.map((p) => (
                          <li key={p.id} className="px-4 py-2.5 text-sm text-gray-200 flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{p.projectName}</span>
                            <span className="text-xs text-gray-400 shrink-0 tabular-nums">SR: {p.srNo}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Designer Projects List + Replacement Dropdown */}
                  {linkedRecords.designerProjects.length > 0 && (
                    <div className="rounded-xl border border-[#2A2A2A] bg-[#181818] overflow-hidden">
                      <div className="px-4 py-2.5 bg-[#1F1F1F] border-b border-[#2A2A2A] flex items-center justify-between">
                        <span className="text-sm font-bold text-white">
                          Projects — Assigned Designer ({linkedRecords.designerProjects.length})
                        </span>
                        <span className="text-xs text-emerald-400 font-medium">
                          Includes scope & module assignments
                        </span>
                      </div>

                      <div className="p-4 border-b border-[#242424] bg-[#151515]">
                        <label className="block text-xs font-semibold text-gray-300 mb-1.5">
                          Reassign Designer Projects To
                        </label>
                        <SearchableSelect
                          value={replacementDesignerEmail}
                          onChange={setReplacementDesignerEmail}
                          options={replacementDesignerOptions.map((o) => ({
                            value: o.value,
                            label: o.label
                          }))}
                          placeholder={`Default: ${OWNER_FALLBACK_NAME}`}
                          searchPlaceholder="Search active designer..."
                          triggerClassName="!bg-[#1F1F1F] !border-[#3A3A3A] !text-white"
                        />
                      </div>

                      <ul className="max-h-36 overflow-y-auto divide-y divide-[#242424]">
                        {linkedRecords.designerProjects.map((p) => (
                          <li key={p.id} className="px-4 py-2.5 text-sm text-gray-200 flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{p.projectName}</span>
                            <span className="text-xs text-gray-400 shrink-0 tabular-nums">SR: {p.srNo}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            {/* Footer */}
            <div className="shrink-0 flex items-center justify-end space-x-3 px-6 py-4 border-t border-[#262626] bg-[#181818]">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setEmployeeToDelete(null);
                  setLinkedRecords(null);
                }}
                className="px-4 py-2.5 rounded-xl text-sm font-semibold text-gray-300 bg-[#222222] hover:bg-[#2C2C2C] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isScanningLinks || isDeleting}
                onClick={handleConfirmDelete}
                className="flex items-center space-x-2 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-red-600 hover:bg-red-500 transition-all shadow-lg shadow-red-600/20 disabled:opacity-50"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Transferring & Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>
                      {linkedRecords &&
                      (linkedRecords.clients.length > 0 || linkedRecords.allMatchedProjects.length > 0)
                        ? 'Transfer & Delete Personnel'
                        : 'Delete Personnel'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
