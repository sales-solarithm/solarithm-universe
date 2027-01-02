'use client';

import React, { useState, useMemo, useCallback } from 'react';
import {
  FolderKanban,
  TrendingUp,
  DollarSign,
  Receipt,
  Scale,
  CheckSquare,
  CreditCard,
  PieChart,
  Clock,
  LineChart,
  Zap,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  parseSafeDate,
  getProjectDate,
  formatCurrency,
  safeNumber,
  createInvoiceProjectIndex,
  findMatchingInvoicesIndexed,
  resolveProjectPaymentStatusIndexed,
} from '@/src/lib/projectUtils';
import OverviewIndiaMap from '@/src/components/OverviewIndiaMap';
import { OutstandingCollectionsModal } from '@/src/components/InvoiceFollowupModals';
import { buildUnpaidCollectionGroups } from '@/src/lib/invoiceFollowupUtils';

interface FinancialPeriodInfo {
  fyStartYear: number;
  fyLabel: string;
  fyShortLabel: string;
  quarter: 1 | 2 | 3 | 4;
  quarterLabel: string;
}

/**
 * Indian Financial Year & Quarter resolver (Apr 1 - Mar 31):
 * - Q1: Apr, May, Jun (months 3, 4, 5)
 * - Q2: Jul, Aug, Sep (months 6, 7, 8)
 * - Q3: Oct, Nov, Dec (months 9, 10, 11)
 * - Q4: Jan, Feb, Mar (months 0, 1, 2)
 */
function getFinancialPeriod(date: Date): FinancialPeriodInfo {
  const year = date.getFullYear();
  const month = date.getMonth();
  const fyStartYear = month >= 3 ? year : year - 1;
  const startYY = String(fyStartYear % 100).padStart(2, '0');
  const endYY = String((fyStartYear + 1) % 100).padStart(2, '0');
  const quarter: 1 | 2 | 3 | 4 =
    month >= 3 && month <= 5
      ? 1
      : month >= 6 && month <= 8
      ? 2
      : month >= 9 && month <= 11
      ? 3
      : 4;
  const fyShortLabel = `FY${startYY}-${endYY}`;
  return {
    fyStartYear,
    fyLabel: `FY ${fyStartYear}-${endYY}`,
    fyShortLabel,
    quarter,
    quarterLabel: `Q${quarter} ${fyShortLabel}`,
  };
}

function getFyLabelsFromStartYear(fyStartYear: number): { fyLabel: string; fyShortLabel: string } {
  const startYY = String(fyStartYear % 100).padStart(2, '0');
  const endYY = String((fyStartYear + 1) % 100).padStart(2, '0');
  return {
    fyLabel: `FY ${fyStartYear}-${endYY}`,
    fyShortLabel: `FY${startYY}-${endYY}`,
  };
}

function isCommissionExpenseRecord(exp: any): boolean {
  const cat = String(exp?.category || exp?.tag || exp?.type || exp?.expenseCategory || '').toLowerCase();
  const desc = String(
    exp?.title || exp?.name || exp?.description || exp?.notes || exp?.remark || exp?.note || ''
  ).toLowerCase();
  return (
    cat.includes('commission') ||
    cat.includes('incentive') ||
    cat.includes('invoice payout') ||
    cat.includes('project payout') ||
    desc.includes('commission') ||
    desc.includes('incentive') ||
    desc.includes('invoice payout') ||
    desc.includes('designer commission') ||
    desc.includes('sales commission')
  );
}

function extractNonCommissionPayrollRecord(
  rec: any,
  fallbackYear: number,
  fallbackMonth: number
): { year: number; month: number; amount: number } | null {
  const basic = safeNumber(rec?.basicPay ?? rec?.earnings?.basic ?? rec?.baseSalary ?? rec?.basicSalary);
  const allowances =
    safeNumber(
      rec?.allowances ??
        rec?.earnings?.allowances ??
        rec?.earnings?.otherAllowance ??
        rec?.earnings?.othAllow ??
        0
    ) +
    safeNumber(rec?.earnings?.hra ?? 0) +
    safeNumber(rec?.earnings?.conveyance ?? 0) +
    safeNumber(rec?.earnings?.da ?? 0);
  const bonus = safeNumber(rec?.bonus ?? rec?.earnings?.bonus ?? 0);
  let nonCommPayroll = basic + allowances + bonus;

  if (
    nonCommPayroll === 0 &&
    (rec?.gross || rec?.grossEarnings || rec?.grossSalary || rec?.netPayable || rec?.net)
  ) {
    const gross = safeNumber(rec?.gross ?? rec?.grossEarnings ?? rec?.grossSalary ?? rec?.netPayable ?? rec?.net);
    const comm = safeNumber(rec?.earnings?.incentive ?? rec?.commissions ?? rec?.incentive ?? 0);
    nonCommPayroll = Math.max(0, gross - comm);
  }

  if (nonCommPayroll <= 0) return null;

  const d = parseSafeDate(rec?.paymentDate || rec?.date || rec?.createdAt || rec?.timestamp);
  let rYear = d ? d.getFullYear() : fallbackYear;
  let rMonth = d ? d.getMonth() : fallbackMonth;

  if (rec?.year && !isNaN(Number(rec.year))) {
    rYear = Number(rec.year);
  } else if (rec?.fy || rec?.financialYear) {
    const fyStr = String(rec.fy || rec.financialYear);
    const m = fyStr.match(/(\d{4})/);
    if (m) rYear = parseInt(m[1], 10);
  }

  if (rec?.month !== undefined && rec?.month !== null) {
    if (typeof rec.month === 'number') {
      rMonth = rec.month;
    } else if (typeof rec.month === 'string') {
      const pm = parseInt(rec.month, 10);
      if (!isNaN(pm)) {
        rMonth = pm;
      } else {
        const mNames = [
          'january', 'february', 'march', 'april', 'may', 'june',
          'july', 'august', 'september', 'october', 'november', 'december',
        ];
        const idx = mNames.indexOf(rec.month.toLowerCase().trim());
        if (idx !== -1) rMonth = idx;
      }
    }
  }

  return { year: rYear, month: rMonth, amount: nonCommPayroll };
}

interface OverviewDashboardProps {
  financialProjects: any[];
  filteredFinancialProjects: any[];
  operationalExpenses: any[];
  operationalIncomes: any[];
  clients: any[];
  salaryHistory: any[];
  invoices: any[];
  invoiceFollowups?: any[];
  pendingApprovalsCount: number;
  selectedMonth: string;
  selectedYear: string;
  selectedMonthShortName: string;
  theme: string;
  onNavigateToApprovals: () => void;
  renderTimeFilterControls: (idPrefix: string) => React.ReactNode;
  getEmployeeName: (email: string | undefined | null) => string;
}

const OverviewDashboard = React.memo(function OverviewDashboard({
  financialProjects,
  filteredFinancialProjects,
  operationalExpenses,
  operationalIncomes,
  clients,
  salaryHistory,
  invoices,
  invoiceFollowups = [],
  pendingApprovalsCount,
  selectedMonth,
  selectedYear,
  selectedMonthShortName,
  theme,
  onNavigateToApprovals,
  renderTimeFilterControls,
  getEmployeeName,
}: OverviewDashboardProps) {
  type MetricPeriod = 'monthly' | 'quarterly' | 'yearly' | 'lastYear' | 'all';
  const [revenuePeriod, setRevenuePeriod] = useState<MetricPeriod>('monthly');
  const [expensePeriod, setExpensePeriod] = useState<MetricPeriod>('monthly');
  const [projectsPeriod, setProjectsPeriod] = useState<MetricPeriod>('monthly');
  const [capacityPeriod, setCapacityPeriod] = useState<MetricPeriod>('monthly');
  const [netProfitPeriod, setNetProfitPeriod] = useState<MetricPeriod>('monthly');
  const [avgCostPeriod, setAvgCostPeriod] = useState<MetricPeriod>('monthly');
  const [isCollectionsModalOpen, setIsCollectionsModalOpen] = useState(false);

  const unpaidCollectionGroups = useMemo(
    () => buildUnpaidCollectionGroups(invoices, invoiceFollowups, clients, getEmployeeName),
    [invoices, invoiceFollowups, clients, getEmployeeName]
  );

  const followedUpClientsCount = useMemo(
    () => unpaidCollectionGroups.filter((g) => g.followup && g.followup.totalCalls > 0).length,
    [unpaidCollectionGroups]
  );

  // Filter out cancelled invoices once for accurate status & financial reconciliation
  const activeInvoices = useMemo(() => {
    return (invoices || []).filter((inv) => {
      if (!inv) return false;
      const status = String(inv.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      return status !== 'cancelled' && status !== 'canceled';
    });
  }, [invoices]);

  const invoiceIndex = useMemo(() => createInvoiceProjectIndex(activeInvoices), [activeInvoices]);

  const getProjectPaymentStatus = useCallback(
    (project: any): { status: 'pending' | 'sent' | 'partially_paid' | 'paid'; label: string } => {
      return resolveProjectPaymentStatusIndexed(project, invoiceIndex);
    },
    [invoiceIndex]
  );

  // Single Unified Pre-Tax Revenue Reconciliation (drives both Revenue Breakdown & All-Time Revenue cards with ₹0 variance)
  const reconciledRevenue = useMemo(() => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const targetYear = selectedYear !== 'all' ? Number(selectedYear) : currentYear;

    let invoicedClearedPreTax = 0;
    let invoicedUnclearedPreTax = 0;
    let invoicedSubtotalTotal = 0;
    let grossInvoiced = 0;
    let totalGST = 0;
    let yearlyInvoicedSubtotal = 0;
    let periodInvoicedSubtotal = 0;

    let paidCount = 0;
    let partialCount = 0;
    let pendingCount = 0;
    let cancelledCount = 0;

    (invoices || []).forEach((inv) => {
      if (!inv) return;
      const status = String(inv.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');

      if (status === 'cancelled' || status === 'canceled') {
        cancelledCount += 1;
        return;
      }

      const payable = safeNumber(inv.totals?.payable ?? inv.payable ?? inv.total);
      const rawGst =
        safeNumber(inv.totals?.totalGST ?? inv.totals?.gst ?? inv.totals?.tax ?? 0) ||
        safeNumber(inv.totals?.cgst ?? 0) +
          safeNumber(inv.totals?.sgst ?? 0) +
          safeNumber(inv.totals?.igst ?? 0);
      const rawSubtotal =
        inv.totals?.subtotal ??
        inv.subtotal ??
        inv.subTotal ??
        inv.taxableValue ??
        inv.totals?.taxable;
      const subtotal =
        rawSubtotal !== undefined && rawSubtotal !== null && safeNumber(rawSubtotal) > 0
          ? safeNumber(rawSubtotal)
          : rawGst > 0 && payable > rawGst
          ? payable - rawGst
          : payable;
      const invGst = rawGst > 0 ? rawGst : Math.max(0, payable - subtotal);

      let collectedRatio = 0;
      if (status === 'paid' || status === 'settled' || status === 'full') {
        collectedRatio = 1;
        paidCount += 1;
      } else if (status === 'partially_paid' || status === 'partial') {
        const rawReceived = safeNumber(inv.amountReceived ?? inv.paidAmount ?? 0);
        collectedRatio = payable > 0 ? Math.min(1, Math.max(0, rawReceived / payable)) : 0;
        partialCount += 1;
      } else {
        collectedRatio = 0;
        pendingCount += 1;
      }

      const clearedPreTax = subtotal * collectedRatio;
      const unclearedPreTax = subtotal - clearedPreTax;

      invoicedClearedPreTax += clearedPreTax;
      invoicedUnclearedPreTax += unclearedPreTax;
      invoicedSubtotalTotal += subtotal;
      grossInvoiced += payable;
      totalGST += invGst;

      const invDate = parseSafeDate(inv.invDate || inv.date || inv.createdAt);
      const invYear = invDate ? invDate.getFullYear() : currentYear;
      const invMonth = invDate ? invDate.getMonth() : currentMonth;

      const matchesYear = selectedYear !== 'all' ? invYear === targetYear : invYear === currentYear;
      if (matchesYear) {
        yearlyInvoicedSubtotal += subtotal;
      }

      let matchesPeriod = true;
      if (selectedYear !== 'all' && invYear !== targetYear) matchesPeriod = false;
      if (selectedMonth !== 'all' && invMonth !== Number(selectedMonth)) matchesPeriod = false;
      if (matchesPeriod) {
        periodInvoicedSubtotal += subtotal;
      }
    });

    // Direct Operational Incomes (/incomes without linkedInvoiceId / invoiceId)
    let directIncomesTotal = 0;
    let directIncomesCount = 0;
    let yearlyDirectIncomes = 0;
    let periodDirectIncomes = 0;

    operationalIncomes.forEach((inc: any) => {
      if (!inc || inc.linkedInvoiceId || inc.invoiceId) return;
      const amount = Number(inc.amount) || Number(inc.total) || Number(inc.value) || 0;
      if (amount <= 0) return;

      directIncomesTotal += amount;
      directIncomesCount += 1;

      const d = parseSafeDate(inc.date || inc.incomeDate || inc.createdAt || inc.timestamp);
      const incYear = d ? d.getFullYear() : currentYear;
      const incMonth = d ? d.getMonth() : currentMonth;

      const matchesYear = selectedYear !== 'all' ? incYear === targetYear : incYear === currentYear;
      if (matchesYear) {
        yearlyDirectIncomes += amount;
      }

      let matchesPeriod = true;
      if (selectedYear !== 'all' && incYear !== targetYear) matchesPeriod = false;
      if (selectedMonth !== 'all' && incMonth !== Number(selectedMonth)) matchesPeriod = false;
      if (matchesPeriod) {
        periodDirectIncomes += amount;
      }
    });

    // Uninvoiced Projects (projects without any non-cancelled linked invoice)
    let uninvoicedPipelineRaw = 0;
    let uninvoicedCount = 0;
    let yearlyUninvoicedPipeline = 0;
    let periodUninvoicedPipeline = 0;
    let invoicedProjectsValue = 0;
    let totalProjectRevenue = 0;

    financialProjects.forEach((proj) => {
      const cost = safeNumber(proj.calculatedCost ?? proj.cost ?? proj.amount ?? proj.totalCost);
      totalProjectRevenue += cost;
      const matched = findMatchingInvoicesIndexed(proj, invoiceIndex);
      if (matched.length === 0) {
        uninvoicedPipelineRaw += cost;
        uninvoicedCount += 1;

        const d = getProjectDate(proj);
        const pYear = d ? d.getFullYear() : currentYear;
        const pMonth = d ? d.getMonth() : currentMonth;

        const matchesYear = selectedYear !== 'all' ? pYear === targetYear : pYear === currentYear;
        if (matchesYear) {
          yearlyUninvoicedPipeline += cost;
        }

        let matchesPeriod = true;
        if (selectedYear !== 'all' && pYear !== targetYear) matchesPeriod = false;
        if (selectedMonth !== 'all' && pMonth !== Number(selectedMonth)) matchesPeriod = false;
        if (matchesPeriod) {
          periodUninvoicedPipeline += cost;
        }
      } else {
        invoicedProjectsValue += cost;
      }
    });

    // Round each bucket once so displayed Cleared + Uncleared + Uninvoiced Pipeline === Total to the exact rupee
    const clearedRevenue = Math.round(invoicedClearedPreTax + directIncomesTotal);
    const unclearedRevenue = Math.round(invoicedUnclearedPreTax);
    const uninvoicedPipeline = Math.round(uninvoicedPipelineRaw);
    const totalRevenue = clearedRevenue + unclearedRevenue + uninvoicedPipeline;

    const yearlyRevenue =
      selectedYear === 'all'
        ? totalRevenue
        : Math.round(yearlyInvoicedSubtotal + yearlyUninvoicedPipeline + yearlyDirectIncomes);

    const periodRevenue =
      selectedYear === 'all' && selectedMonth === 'all'
        ? totalRevenue
        : Math.round(periodInvoicedSubtotal + periodUninvoicedPipeline + periodDirectIncomes);

    return {
      clearedRevenue,
      unclearedRevenue,
      uninvoicedPipeline,
      totalRevenue,
      yearlyRevenue,
      periodRevenue,
      invoicedClearedPreTax,
      invoicedUnclearedPreTax,
      preTaxBilled: invoicedSubtotalTotal,
      grossInvoiced,
      gstAmount: totalGST,
      directIncomesTotal,
      directIncomesCount,
      periodDirectIncomes,
      paidCount,
      partialCount,
      pendingCount,
      cancelledCount,
      uninvoicedCount,
      invoicedProjectsValue,
      totalProjectRevenue,
    };
  }, [invoices, operationalIncomes, financialProjects, invoiceIndex, selectedYear, selectedMonth]);

  // Enterprise Financial Metrics Engine (Consolidated Reconciled Pre-Tax Revenue + Expenses + Non-Commission Payroll Overheads)
  const financialMetrics = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const currentQuarter = Math.floor(currentMonth / 3);
    const targetYear = selectedYear !== 'all' ? Number(selectedYear) : currentYear;

    let periodProjectRevenue = 0;
    let periodProjectCommissions = 0;
    let totalExpensesAllTime = 0;
    let yearlyExpenses = 0;
    let quarterlyExpenses = 0;

    const clientRevenueMap: Record<string, { revenue: number; projectCount: number }> = {};

    // 1. Project Invoiced Revenue & Commission Outflows from filteredFinancialProjects (strictly for selected time window)
    filteredFinancialProjects.forEach((p) => {
      const cost = safeNumber(p.calculatedCost ?? p.cost ?? p.amount ?? p.totalCost);
      const desComm = safeNumber(p.designerCommission);
      const salesComm = safeNumber(p.salesCommission);
      const totalCommExp = safeNumber(p.totalCommissionExpense ?? (desComm + salesComm));

      periodProjectRevenue += cost;
      periodProjectCommissions += totalCommExp;

      const clientName = p.clientName || p.matchedClient?.companyName || 'Unknown Client';
      if (!clientRevenueMap[clientName]) {
        clientRevenueMap[clientName] = { revenue: 0, projectCount: 0 };
      }
      clientRevenueMap[clientName].revenue += cost;
      clientRevenueMap[clientName].projectCount += 1;
    });

    // 1b. Calculate All-Time & YTD Project Revenue & Commissions from all financialProjects
    let allTimeProjectRevenue = 0;
    financialProjects.forEach((p) => {
      const cost = safeNumber(p.calculatedCost ?? p.cost ?? p.amount ?? p.totalCost);
      const desComm = safeNumber(p.designerCommission);
      const salesComm = safeNumber(p.salesCommission);
      const totalCommExp = safeNumber(p.totalCommissionExpense ?? (desComm + salesComm));

      allTimeProjectRevenue += cost;
      totalExpensesAllTime += totalCommExp;

      const d = getProjectDate(p);
      const pYear = d ? d.getFullYear() : currentYear;
      const pMonth = d ? d.getMonth() : currentMonth;
      const pQuarter = d ? Math.floor(pMonth / 3) : currentQuarter;

      const isTargetYear = selectedYear !== 'all' ? pYear === targetYear : pYear === currentYear;
      if (isTargetYear) {
        yearlyExpenses += totalCommExp;

        if (pQuarter === currentQuarter) {
          quarterlyExpenses += totalCommExp;
        }
      }
    });

    // 2. Solarithm Flow: Operational Expenses Outflows (/expenses)
    // Exclude commission settlements / invoice payouts to prevent double-counting against project commissions
    let periodOperationalExpenses = 0;
    operationalExpenses.forEach((exp: any) => {
      const cat = String(exp.category || exp.tag || exp.type || exp.expenseCategory || '').toLowerCase();
      const desc = String(exp.title || exp.name || exp.description || exp.notes || exp.remark || exp.note || '').toLowerCase();
      const isCommissionOrPayout =
        cat.includes('commission') ||
        cat.includes('incentive') ||
        cat.includes('invoice payout') ||
        cat.includes('project payout') ||
        desc.includes('commission') ||
        desc.includes('incentive') ||
        desc.includes('invoice payout') ||
        desc.includes('designer commission') ||
        desc.includes('sales commission');

      if (isCommissionOrPayout) return;

      const amount = Number(exp.amount) || Number(exp.total) || Number(exp.value) || 0;
      if (amount <= 0) return;

      totalExpensesAllTime += amount;

      const d = parseSafeDate(exp.date || exp.expenseDate || exp.createdAt || exp.timestamp);
      const expYear = d ? d.getFullYear() : currentYear;
      const expMonth = d ? d.getMonth() : currentMonth;
      const expQuarter = d ? Math.floor(expMonth / 3) : currentQuarter;

      const matchesYear = selectedYear !== 'all' ? expYear === targetYear : expYear === currentYear;
      if (matchesYear) {
        yearlyExpenses += amount;
        if (expQuarter === currentQuarter) {
          quarterlyExpenses += amount;
        }
      }

      let matchesPeriod = true;
      if (selectedYear !== 'all' && expYear !== targetYear) matchesPeriod = false;
      if (selectedMonth !== 'all' && expMonth !== Number(selectedMonth)) matchesPeriod = false;

      if (matchesPeriod) {
        periodOperationalExpenses += amount;
      }
    });

    // 3. Direct Operational Incomes are sourced from reconciledRevenue to guarantee exact ₹0 variance
    const periodOperationalIncomes = reconciledRevenue.periodDirectIncomes;

    // 4. Payroll Overhead from Salary Slips (ONLY non-commission: Base Salary + Allowances + Bonuses, strictly excluding earnings.incentive)
    let periodPayrollOverhead = 0;
    salaryHistory.forEach((rec: any) => {
      const basic = safeNumber(rec.basicPay ?? rec.earnings?.basic ?? rec.baseSalary ?? rec.basicSalary);
      const allowances =
        safeNumber(rec.allowances ?? rec.earnings?.allowances ?? rec.earnings?.otherAllowance ?? rec.earnings?.othAllow ?? 0) +
        safeNumber(rec.earnings?.hra ?? 0) +
        safeNumber(rec.earnings?.conveyance ?? 0) +
        safeNumber(rec.earnings?.da ?? 0);
      const bonus = safeNumber(rec.bonus ?? rec.earnings?.bonus ?? 0);
      let nonCommissionPayroll = basic + allowances + bonus;

      if (nonCommissionPayroll === 0 && (rec.gross || rec.grossEarnings || rec.grossSalary || rec.netPayable || rec.net)) {
        const gross = safeNumber(rec.gross ?? rec.grossEarnings ?? rec.grossSalary ?? rec.netPayable ?? rec.net);
        const comm = safeNumber(rec.earnings?.incentive ?? rec.commissions ?? rec.incentive ?? 0);
        nonCommissionPayroll = Math.max(0, gross - comm);
      }

      if (nonCommissionPayroll <= 0) return;

      totalExpensesAllTime += nonCommissionPayroll;

      const d = parseSafeDate(rec.paymentDate || rec.date || rec.createdAt || rec.timestamp);
      let recYear: number = d ? d.getFullYear() : currentYear;
      let recMonth: number = d ? d.getMonth() : currentMonth;

      if (rec.year && !isNaN(Number(rec.year))) {
        recYear = Number(rec.year);
      } else if (rec.fy || rec.financialYear) {
        const fyStr = String(rec.fy || rec.financialYear);
        const m = fyStr.match(/(\d{4})/);
        if (m) recYear = parseInt(m[1], 10);
      }

      if (rec.month !== undefined && rec.month !== null) {
        if (typeof rec.month === 'number') {
          recMonth = rec.month;
        } else if (typeof rec.month === 'string') {
          const parsedM = parseInt(rec.month, 10);
          if (!isNaN(parsedM)) {
            recMonth = parsedM;
          } else {
            const monthNames = [
              'january', 'february', 'march', 'april', 'may', 'june',
              'july', 'august', 'september', 'october', 'november', 'december',
            ];
            const idx = monthNames.indexOf(rec.month.toLowerCase().trim());
            if (idx !== -1) recMonth = idx;
          }
        }
      }

      const recQuarter = Math.floor(recMonth / 3);
      const matchesYear = selectedYear !== 'all' ? recYear === targetYear : recYear === currentYear;
      if (matchesYear) {
        yearlyExpenses += nonCommissionPayroll;
        if (recQuarter === currentQuarter) {
          quarterlyExpenses += nonCommissionPayroll;
        }
      }

      let matchesPeriod = true;
      if (selectedYear !== 'all' && recYear !== targetYear) matchesPeriod = false;
      if (selectedMonth !== 'all' && recMonth !== Number(selectedMonth)) matchesPeriod = false;

      if (matchesPeriod) {
        periodPayrollOverhead += nonCommissionPayroll;
      }
    });

    // 5. Total Net Inflows, Outflows, and Net Profit (strictly synchronized with reconciledRevenue)
    const totalRevenueAllTime = reconciledRevenue.totalRevenue;
    const yearlyRevenue = reconciledRevenue.yearlyRevenue;
    const periodRevenue = reconciledRevenue.periodRevenue;
    const periodExpenses = periodProjectCommissions + periodPayrollOverhead + periodOperationalExpenses;
    const netProfitPeriod = periodRevenue - periodExpenses;

    if (selectedYear === 'all') {
      yearlyExpenses = totalExpensesAllTime;
    }

    const netProfitYearly = yearlyRevenue - yearlyExpenses;

    let topClient = { name: 'None', revenue: 0, projectCount: 0 };
    Object.entries(clientRevenueMap).forEach(([name, data]) => {
      if (data.revenue > topClient.revenue || (topClient.name === 'None' && data.projectCount > 0)) {
        topClient = { name, ...data };
      }
    });

    const projectCount = filteredFinancialProjects.length;
    const avgCostPerProject = projectCount > 0 ? periodProjectRevenue / projectCount : 0;
    const avgExpensePerProject = projectCount > 0 ? periodExpenses / projectCount : 0;
    const totalApprovedClients =
      clients.filter((c) => String(c.status).toLowerCase() === 'approved').length || clients.length;

    return {
      periodRevenue,
      periodExpenses,
      periodProjectRevenue,
      periodProjectCommissions,
      periodPayrollOverhead,
      periodOperationalExpenses,
      periodOperationalIncomes,
      monthlyRevenue: periodRevenue,
      yearlyRevenue,
      totalRevenueAllTime,
      allTimeProjectRevenue,
      monthlyExpenses: periodExpenses,
      quarterlyExpenses,
      yearlyExpenses,
      totalExpensesAllTime,
      netProfitPeriod,
      netProfitYearly,
      topClient,
      totalProjectsCount: projectCount,
      totalApprovedClients,
      avgCostPerProject,
      avgExpensePerProject,
    };
  }, [filteredFinancialProjects, financialProjects, operationalExpenses, reconciledRevenue, clients, salaryHistory, selectedYear, selectedMonth]);

  const strictlyActiveMonth = useMemo(() => {
    const now = new Date();
    if (selectedMonth !== 'all') return Number(selectedMonth);
    if (selectedYear !== 'all' && Number(selectedYear) !== now.getFullYear()) return 11;
    return now.getMonth();
  }, [selectedMonth, selectedYear]);

  const strictlyActiveYear = useMemo(() => {
    return selectedYear !== 'all' ? Number(selectedYear) : new Date().getFullYear();
  }, [selectedYear]);

  const strictlyActiveMonthName = useMemo(() => {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const yy = String(strictlyActiveYear % 100).padStart(2, '0');
    return `${monthNames[strictlyActiveMonth] || 'Month'} '${yy}`;
  }, [strictlyActiveMonth, strictlyActiveYear]);

  const activeFinancialPeriod = useMemo(
    () => getFinancialPeriod(new Date(strictlyActiveYear, strictlyActiveMonth, 1)),
    [strictlyActiveYear, strictlyActiveMonth]
  );

  const lastFyStartYear = activeFinancialPeriod.fyStartYear - 1;
  const lastFyLabels = useMemo(
    () => getFyLabelsFromStartYear(lastFyStartYear),
    [lastFyStartYear]
  );

  const getPeriodLabel = useCallback(
    (period: MetricPeriod): string => {
      if (period === 'monthly') return strictlyActiveMonthName;
      if (period === 'quarterly') return activeFinancialPeriod.quarterLabel;
      if (period === 'yearly') return activeFinancialPeriod.fyLabel;
      if (period === 'lastYear') return lastFyLabels.fyLabel;
      return 'All-Time';
    },
    [strictlyActiveMonthName, activeFinancialPeriod, lastFyLabels]
  );

  // Unified Period Aggregates for M | Q | Y | LY | All toggles using Indian Financial Year (Apr 1 - Mar 31)
  // and canonical project date (getProjectDate) + direct income / expense / non-commission payroll date logic.
  const periodAggregates = useMemo(() => {
    type Bucket = {
      revenue: number;
      expenses: number;
      projectCount: number;
      projectRevenue: number;
      capacityKwp: number;
    };
    const makeBucket = (): Bucket => ({
      revenue: 0,
      expenses: 0,
      projectCount: 0,
      projectRevenue: 0,
      capacityKwp: 0,
    });
    const buckets: Record<MetricPeriod, Bucket> = {
      monthly: makeBucket(),
      quarterly: makeBucket(),
      yearly: makeBucket(),
      lastYear: makeBucket(),
      all: makeBucket(),
    };

    const now = new Date();
    const fallbackYear = now.getFullYear();
    const fallbackMonth = now.getMonth();

    const addToMatchingBuckets = (
      year: number,
      month: number,
      fn: (b: Bucket) => void
    ) => {
      fn(buckets.all);
      const itemFp = getFinancialPeriod(new Date(year, month, 1));
      if (itemFp.fyStartYear === lastFyStartYear) {
        fn(buckets.lastYear);
      }
      if (itemFp.fyStartYear === activeFinancialPeriod.fyStartYear) {
        fn(buckets.yearly);
        if (itemFp.quarter === activeFinancialPeriod.quarter) {
          fn(buckets.quarterly);
        }
      }
      if (year === strictlyActiveYear && month === strictlyActiveMonth) {
        fn(buckets.monthly);
      }
    };

    const extractCapacityKwp = (proj: any): number => {
      const rawCap = proj.plantCapacity ?? proj.systemCapacity ?? proj.capacity ?? 0;
      const rawStr = String(rawCap).trim();
      const parsedNum =
        typeof rawCap === 'number'
          ? rawCap
          : parseFloat(rawStr.replace(/[^\d.-]/g, ''));
      if (!Number.isFinite(parsedNum) || parsedNum <= 0) return 0;

      const unitRaw = String(proj.capacityUnit || '').trim().toUpperCase();
      const strUpper = rawStr.toUpperCase();
      if (unitRaw === 'MW' || unitRaw === 'MWP' || (!unitRaw && strUpper.includes('MW'))) {
        return parsedNum * 1000;
      }
      if (unitRaw === 'W' || unitRaw === 'WP' || (!unitRaw && /\bWP?\b/.test(strUpper) && !strUpper.includes('KW'))) {
        return parsedNum / 1000;
      }
      return parsedNum;
    };

    // 1. Projects: canonical project revenue, projectCount, capacityKwp, and project commissions
    // all anchored to the exact same canonical getProjectDate(proj) so Net Profit never drifts
    // across months when an invoice is issued in a different period than the project.
    (financialProjects || []).forEach((proj: any) => {
      const d = getProjectDate(proj);
      const pYear = d ? d.getFullYear() : fallbackYear;
      const pMonth = d ? d.getMonth() : fallbackMonth;
      const cost = safeNumber(proj.calculatedCost ?? proj.cost ?? proj.amount ?? proj.totalCost);
      const desComm = safeNumber(proj.designerCommission);
      const salesComm = safeNumber(proj.salesCommission);
      const totalCommExp = safeNumber(proj.totalCommissionExpense ?? (desComm + salesComm));
      const capKwp = extractCapacityKwp(proj);

      addToMatchingBuckets(pYear, pMonth, (b) => {
        b.projectCount += 1;
        b.projectRevenue += cost;
        b.revenue += cost;
        b.capacityKwp += capKwp;
        b.expenses += totalCommExp;
      });
    });

    // 2. Direct Operational Incomes (without linkedInvoiceId / invoiceId)
    (operationalIncomes || []).forEach((inc: any) => {
      if (!inc || inc.linkedInvoiceId || inc.invoiceId) return;
      const amount = Number(inc.amount) || Number(inc.total) || Number(inc.value) || 0;
      if (amount <= 0) return;

      const d = parseSafeDate(inc.date || inc.incomeDate || inc.createdAt || inc.timestamp);
      const incYear = d ? d.getFullYear() : fallbackYear;
      const incMonth = d ? d.getMonth() : fallbackMonth;
      addToMatchingBuckets(incYear, incMonth, (b) => {
        b.revenue += amount;
      });
    });

    // 4. Non-Commission Operational Expenses
    (operationalExpenses || []).forEach((exp: any) => {
      if (isCommissionExpenseRecord(exp)) return;
      const amount = safeNumber(exp.amount ?? exp.total ?? exp.value ?? exp.cost ?? 0);
      if (amount <= 0) return;

      const d = parseSafeDate(exp.date || exp.expenseDate || exp.createdAt || exp.timestamp);
      const expYear = d ? d.getFullYear() : fallbackYear;
      const expMonth = d ? d.getMonth() : fallbackMonth;
      addToMatchingBuckets(expYear, expMonth, (b) => {
        b.expenses += amount;
      });
    });

    // 5. Non-Commission Payroll Overheads
    (salaryHistory || []).forEach((rec: any) => {
      const parsed = extractNonCommissionPayrollRecord(rec, strictlyActiveYear, strictlyActiveMonth);
      if (!parsed) return;
      addToMatchingBuckets(parsed.year, parsed.month, (b) => {
        b.expenses += parsed.amount;
      });
    });

    const finalize = (b: Bucket) => ({
      revenue: Math.round(b.revenue),
      expenses: Math.round(b.expenses),
      netProfit: Math.round(b.revenue - b.expenses),
      projectCount: b.projectCount,
      projectRevenue: b.projectRevenue,
      avgCostPerProject: b.projectCount > 0 ? b.projectRevenue / b.projectCount : 0,
      capacityKwp: b.capacityKwp,
      capacityMwp: b.capacityKwp / 1000,
    });

    return {
      monthly: finalize(buckets.monthly),
      quarterly: finalize(buckets.quarterly),
      yearly: finalize(buckets.yearly),
      lastYear: finalize(buckets.lastYear),
      all: finalize(buckets.all),
    };
  }, [
    financialProjects,
    operationalIncomes,
    operationalExpenses,
    salaryHistory,
    strictlyActiveYear,
    strictlyActiveMonth,
    activeFinancialPeriod,
    lastFyStartYear,
  ]);

  const currentExpenseValue = useMemo(() => ({
    value: periodAggregates[expensePeriod].expenses,
    label: getPeriodLabel(expensePeriod),
  }), [periodAggregates, expensePeriod, getPeriodLabel]);

  const renderPeriodToggleBar = (
    activePeriod: MetricPeriod,
    onSelect: (p: MetricPeriod) => void,
    rightLabel: string
  ) => (
    <div className="mt-2 flex items-center space-x-1 border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
      {(['monthly', 'quarterly', 'yearly', 'lastYear', 'all'] as const).map((period) => (
        <button
          key={period}
          type="button"
          onClick={() => onSelect(period)}
          className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors uppercase cursor-pointer ${
            activePeriod === period
              ? 'bg-[#D4AF37] text-black font-bold'
              : 'bg-gray-100 dark:bg-[#121212] text-gray-600 dark:text-gray-400 hover:text-black dark:hover:text-white'
          }`}
        >
          {period === 'monthly'
            ? 'M'
            : period === 'quarterly'
            ? 'Q'
            : period === 'yearly'
            ? 'Y'
            : period === 'lastYear'
            ? 'LY'
            : 'All'}
        </button>
      ))}
      <span className="text-[10px] text-gray-500 ml-auto truncate pl-1 font-medium">
        {rightLabel}
      </span>
    </div>
  );

  const invoiceMetrics = useMemo(() => {
    const periodInvoices = invoices.filter((inv) => {
      if (selectedMonth === 'all' && selectedYear === 'all') return true;
      const d = parseSafeDate(inv.invDate || inv.date || inv.createdAt);
      if (!d) return selectedMonth === 'all' && selectedYear === 'all';
      if (selectedYear !== 'all' && d.getFullYear() !== Number(selectedYear)) return false;
      if (selectedMonth !== 'all' && d.getMonth() !== Number(selectedMonth)) return false;
      return true;
    });

    const unpaidPeriodInvoices = periodInvoices.filter(
      (inv) => String(inv.status || '').toLowerCase().trim() !== 'paid'
    );
    const invoiceReceivables = unpaidPeriodInvoices.reduce((acc, inv) => {
      const val = safeNumber(inv.totals?.payable ?? inv.payable ?? inv.total);
      return acc + val;
    }, 0);

    let projectReceivables = 0;
    let pendingProjectsCount = 0;

    filteredFinancialProjects.forEach((proj) => {
      const cost = safeNumber(proj.calculatedCost ?? proj.cost ?? proj.amount);
      const paymentInfo = getProjectPaymentStatus(proj);

      if (paymentInfo.status === 'paid') {
        // paid
      } else if (paymentInfo.status === 'partially_paid') {
        projectReceivables += cost * 0.5;
        pendingProjectsCount += 1;
      } else {
        projectReceivables += cost;
        pendingProjectsCount += 1;
      }
    });

    const outstandingReceivables =
      invoiceReceivables > 0 ? invoiceReceivables : projectReceivables > 0 ? projectReceivables : 0;

    const outstandingCount = unpaidPeriodInvoices.length > 0 ? unpaidPeriodInvoices.length : pendingProjectsCount;

    return {
      outstandingReceivables,
      outstandingCount,
      periodInvoicesCount: periodInvoices.length,
      totalInvoicesCount: invoices.length,
    };
  }, [invoices, filteredFinancialProjects, getProjectPaymentStatus, selectedMonth, selectedYear]);

  const paymentPipelineMetrics = useMemo(() => {
    let pending = 0;
    let sent = 0;
    let partiallyPaid = 0;
    let paid = 0;

    filteredFinancialProjects.forEach((proj) => {
      const paymentInfo = getProjectPaymentStatus(proj);
      if (paymentInfo.status === 'paid') {
        paid += 1;
      } else if (paymentInfo.status === 'partially_paid') {
        partiallyPaid += 1;
      } else if (paymentInfo.status === 'sent') {
        sent += 1;
      } else {
        pending += 1;
      }
    });

    return {
      pending,
      sent,
      partiallyPaid,
      paid,
      total: filteredFinancialProjects.length,
    };
  }, [filteredFinancialProjects, getProjectPaymentStatus]);

  const revenueBreakdown = reconciledRevenue;

  const monthlyChartData = useMemo(() => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const slots: Array<{ key: string; name: string; revenue: number; expenses: number }> = [];
    const slotByKey = new Map<string, { key: string; name: string; revenue: number; expenses: number }>();

    if (selectedYear === 'all') {
      // Rolling forward 12-month timeline ending with the current month (e.g. Feb '26 ... Jan '27)
      for (let offset = 11; offset >= 0; offset -= 1) {
        const d = new Date(currentYear, currentMonth - offset, 1);
        const y = d.getFullYear();
        const m = d.getMonth();
        const yy = String(y % 100).padStart(2, '0');
        const slot = {
          key: `${y}-${m}`,
          name: `${monthNames[m]} '${yy}`,
          revenue: 0,
          expenses: 0,
        };
        slots.push(slot);
        slotByKey.set(slot.key, slot);
      }
    } else {
      // Specific year selected: show all 12 months in forward chronological order labeled with 'YY
      const targetYear = Number(selectedYear);
      const yy = String(targetYear % 100).padStart(2, '0');
      for (let m = 0; m < 12; m += 1) {
        const slot = {
          key: `${targetYear}-${m}`,
          name: `${monthNames[m]} '${yy}`,
          revenue: 0,
          expenses: 0,
        };
        slots.push(slot);
        slotByKey.set(slot.key, slot);
      }
    }

    (financialProjects || []).forEach((p) => {
      const d = getProjectDate(p);
      const projYear = d ? d.getFullYear() : currentYear;
      const projMonth = d ? d.getMonth() : currentMonth;
      const bucket = slotByKey.get(`${projYear}-${projMonth}`);
      if (!bucket) return;

      const cost = safeNumber(p.calculatedCost ?? p.cost ?? p.amount ?? p.totalCost);
      const commExp = safeNumber(
        p.totalCommissionExpense ?? safeNumber(p.designerCommission) + safeNumber(p.salesCommission)
      );
      bucket.revenue += cost;
      bucket.expenses += commExp;
    });

    (operationalExpenses || []).forEach((exp: any) => {
      if (isCommissionExpenseRecord(exp)) return;
      const amount = safeNumber(exp.amount ?? exp.total ?? exp.value ?? exp.cost ?? 0);
      if (amount <= 0) return;

      const d = parseSafeDate(exp.date || exp.expenseDate || exp.createdAt || exp.timestamp);
      const expYear = d ? d.getFullYear() : currentYear;
      const expMonth = d ? d.getMonth() : currentMonth;
      const bucket = slotByKey.get(`${expYear}-${expMonth}`);
      if (bucket) {
        bucket.expenses += amount;
      }
    });

    (operationalIncomes || []).forEach((inc: any) => {
      if (!inc || inc.linkedInvoiceId || inc.invoiceId) return;
      const amount = Number(inc.amount) || Number(inc.total) || Number(inc.value) || 0;
      if (amount <= 0) return;

      const d = parseSafeDate(inc.date || inc.incomeDate || inc.createdAt || inc.timestamp);
      const incYear = d ? d.getFullYear() : currentYear;
      const incMonth = d ? d.getMonth() : currentMonth;
      const bucket = slotByKey.get(`${incYear}-${incMonth}`);
      if (bucket) {
        bucket.revenue += amount;
      }
    });

    // Include non-commission base payroll (salaryHistory) so chart expenses match KPI cards
    (salaryHistory || []).forEach((rec: any) => {
      const parsed = extractNonCommissionPayrollRecord(rec, currentYear, currentMonth);
      if (!parsed) return;
      const bucket = slotByKey.get(`${parsed.year}-${parsed.month}`);
      if (bucket) {
        bucket.expenses += parsed.amount;
      }
    });

    return slots.map(({ name, revenue, expenses }) => ({
      name,
      revenue: Math.round(revenue),
      expenses: Math.round(expenses),
    }));
  }, [financialProjects, operationalExpenses, operationalIncomes, salaryHistory, selectedYear]);

  return (
    <div className="w-full space-y-8">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold mb-0.5 text-gray-900 dark:text-white">Master Overview</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Financial health, cash flow projections, and project operations summary.
          </p>
        </div>
        {renderTimeFilterControls('dashboard-header')}
      </div>

      {/* Enterprise Financial KPI Cards Grid (UIX-01 Light/Dark Contrast Enforced) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-4">
        {/* 1. Total Projects with M | Q | Y | All Toggle */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Total Projects
            </span>
            <div className="p-2 rounded-lg bg-gray-100 dark:bg-[#121212] text-[#D4AF37]">
              <FolderKanban className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-baseline space-x-2">
                <span className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                  {periodAggregates[projectsPeriod].projectCount}
                </span>
                <span className="text-xs text-gray-500 dark:text-gray-400">Projects</span>
              </div>
              <span className="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums">
                {financialMetrics.totalApprovedClients} Clients
              </span>
            </div>
            {renderPeriodToggleBar(
              projectsPeriod,
              setProjectsPeriod,
              getPeriodLabel(projectsPeriod)
            )}
          </div>
        </div>

        {/* 2. Total Capacity Designed (kWp / MWp) with M | Q | Y | All Toggle */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Total Capacity Designed
            </span>
            <div className="p-2 rounded-lg bg-[#D4AF37]/10 text-[#D4AF37]">
              <Zap className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-baseline space-x-1.5 min-w-0">
                <span className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums truncate">
                  {periodAggregates[capacityPeriod].capacityKwp.toLocaleString('en-IN', {
                    maximumFractionDigits: 1,
                  })}
                </span>
                <span className="text-xs font-semibold text-[#D4AF37] shrink-0">kWp</span>
              </div>
              <span className="text-[10px] font-medium text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                {periodAggregates[capacityPeriod].capacityMwp.toFixed(2)} MWp
              </span>
            </div>
            {renderPeriodToggleBar(
              capacityPeriod,
              setCapacityPeriod,
              getPeriodLabel(capacityPeriod)
            )}
          </div>
        </div>

        {/* 3. Unified Revenue Card with M | Q | Y | LY | All Toggle */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Revenue
            </span>
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                {formatCurrency(periodAggregates[revenuePeriod].revenue)}
              </div>
              <span className="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                All: {formatCurrency(periodAggregates.all.revenue)}
              </span>
            </div>
            {renderPeriodToggleBar(
              revenuePeriod,
              setRevenuePeriod,
              getPeriodLabel(revenuePeriod)
            )}
          </div>
        </div>

        {/* 5. Total Expenses with M | Q | Y | All Toggle */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Total Expenses
            </span>
            <div className="p-2 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <Receipt className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="text-2xl font-bold text-rose-600 dark:text-rose-400 tabular-nums">
              {formatCurrency(currentExpenseValue.value)}
            </div>
            {renderPeriodToggleBar(
              expensePeriod,
              setExpensePeriod,
              currentExpenseValue.label
            )}
          </div>
        </div>

        {/* 6. Net Profit / Loss with M | Q | Y | All Toggle */}
        {(() => {
          const activeNetProfit = periodAggregates[netProfitPeriod].netProfit;
          const isPositive = activeNetProfit >= 0;
          return (
            <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  Net Profit
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider ${
                      isPositive
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                        : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                    }`}
                  >
                    {isPositive ? 'Profit' : 'Loss'}
                  </span>
                  <div
                    className={`p-2 rounded-lg ${
                      isPositive
                        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    <Scale className="w-4 h-4" />
                  </div>
                </div>
              </div>
              <div className="mt-2">
                <div
                  className={`text-2xl font-bold tabular-nums ${
                    isPositive
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatCurrency(activeNetProfit)}
                </div>
                {renderPeriodToggleBar(
                  netProfitPeriod,
                  setNetProfitPeriod,
                  getPeriodLabel(netProfitPeriod)
                )}
              </div>
            </div>
          );
        })()}

        {/* 6. Pending Approvals KPI Card */}
        <div
          onClick={onNavigateToApprovals}
          className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37] rounded-xl p-4 transition-all shadow-sm cursor-pointer group"
          title="Click to view Approvals queue"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 group-hover:text-[#D4AF37] transition-colors">
              Pending Approvals
            </span>
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 group-hover:scale-105 transition-transform">
              <CheckSquare className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline space-x-2">
              <span className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {pendingApprovalsCount}
              </span>
              <span className="text-xs text-gray-500 dark:text-gray-400">Items Queued</span>
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Action Required:</span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                  pendingApprovalsCount > 0
                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                }`}
              >
                {pendingApprovalsCount > 0 ? 'Review Pending' : 'All Clear'}
              </span>
            </div>
          </div>
        </div>

        {/* 6. Payment Pipeline */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Payment Pipeline
            </span>
            <div className="p-2 rounded-lg bg-gray-100 dark:bg-[#121212] text-[#D4AF37]">
              <CreditCard className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="bg-gray-50 dark:bg-[#141414] border border-rose-500/30 rounded-lg px-2 py-1 flex items-center justify-between">
                <span className="text-[10px] font-medium text-rose-600 dark:text-rose-400">Pending</span>
                <span className="text-xs font-bold text-gray-900 dark:text-white tabular-nums">
                  {paymentPipelineMetrics.pending}
                </span>
              </div>
              <div className="bg-gray-50 dark:bg-[#141414] border border-amber-500/30 rounded-lg px-2 py-1 flex items-center justify-between">
                <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">Sent</span>
                <span className="text-xs font-bold text-gray-900 dark:text-white tabular-nums">
                  {paymentPipelineMetrics.sent}
                </span>
              </div>
              <div className="bg-gray-50 dark:bg-[#141414] border border-amber-500/30 rounded-lg px-2 py-1 flex items-center justify-between">
                <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">Partial</span>
                <span className="text-xs font-bold text-gray-900 dark:text-white tabular-nums">
                  {paymentPipelineMetrics.partiallyPaid}
                </span>
              </div>
              <div className="bg-gray-50 dark:bg-[#141414] border border-[#D4AF37]/40 rounded-lg px-2 py-1 flex items-center justify-between">
                <span className="text-[10px] font-medium text-[#D4AF37]">Paid</span>
                <span className="text-xs font-bold text-gray-900 dark:text-white tabular-nums">
                  {paymentPipelineMetrics.paid}
                </span>
              </div>
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Total Projects:</span>
              <span className="tabular-nums text-gray-800 dark:text-gray-200 font-semibold">
                {paymentPipelineMetrics.total} Total
              </span>
            </div>
          </div>
        </div>

        {/* 7. Avg Cost per Project with M | Q | Y | All Toggle */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Avg Cost / Project
            </span>
            <div className="p-2 rounded-lg bg-gray-100 dark:bg-[#121212] text-[#D4AF37]">
              <PieChart className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
                {formatCurrency(periodAggregates[avgCostPeriod].avgCostPerProject)}
              </div>
              <span className="text-[10px] text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                {periodAggregates[avgCostPeriod].projectCount} Proj
              </span>
            </div>
            {renderPeriodToggleBar(
              avgCostPeriod,
              setAvgCostPeriod,
              getPeriodLabel(avgCostPeriod)
            )}
          </div>
        </div>

        {/* 8. Outstanding Receivables (Clickable -> Opens Collections & Sales Follow-Up Modal) */}
        <button
          type="button"
          onClick={() => setIsCollectionsModalOpen(true)}
          className="text-left w-full bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37] rounded-xl p-4 transition-all shadow-sm cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Outstanding Receivables
            </span>
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 group-hover:bg-[#D4AF37]/15 group-hover:text-[#D4AF37] transition-colors">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
              {formatCurrency(invoiceMetrics.outstandingReceivables)}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2 gap-2">
              <span className="font-semibold text-amber-600 dark:text-amber-400 tabular-nums truncate">
                {invoiceMetrics.outstandingCount} Unpaid
                {followedUpClientsCount > 0 ? ` · ${followedUpClientsCount} called` : ''}
              </span>
              <span className="text-[11px] font-semibold text-[#B8890D] dark:text-[#D4AF37] group-hover:translate-x-0.5 transition-transform whitespace-nowrap shrink-0">
                View Follow-Ups →
              </span>
            </div>
          </div>
        </button>
      </div>

      {/* Master Analytics Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mt-6">
        {/* Panel 1: Cash Flow Projection */}
        <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/40 transition-all lg:col-span-2 flex flex-col justify-between shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
            <div>
              <div className="flex items-center space-x-2">
                <LineChart className="w-4 h-4 text-[#D4AF37]" />
                <h3 className="text-base font-semibold text-gray-900 dark:text-white">Cash Flow Projection</h3>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {selectedYear === 'all'
                  ? 'Rolling 12-Month Revenue & Total Expenses (Incl. Payroll & Commissions)'
                  : `${selectedYear} Monthly Revenue & Total Expenses (Incl. Payroll & Commissions)`}
              </p>
            </div>
            <div className="flex items-center space-x-4 text-xs tabular-nums">
              <div className="flex items-center space-x-1.5">
                <span className="w-3 h-3 rounded-sm bg-[#D4AF37] inline-block shadow-sm"></span>
                <span className="text-gray-600 dark:text-gray-300">Revenue</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-3 h-3 rounded-sm bg-[#E57373] inline-block shadow-sm"></span>
                <span className="text-gray-600 dark:text-gray-300">Expenses</span>
              </div>
            </div>
          </div>

          <div className="w-full h-72 min-h-[288px] min-w-0 pt-2">
            <ResponsiveContainer width="100%" height={270} initialDimension={{ width: 600, height: 270 }}>
              <AreaChart data={monthlyChartData} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#D4AF37" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#D4AF37" stopOpacity={0.0} />
                  </linearGradient>
                  <linearGradient id="colorExpenses" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#E57373" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#E57373" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke={theme === 'dark' ? '#2A2A2A' : '#E5E7EB'}
                  vertical={false}
                />
                <XAxis
                  dataKey="name"
                  stroke="#888888"
                  tick={{ fill: theme === 'dark' ? '#888888' : '#6B7280', fontSize: 11 }}
                  tickLine={{ stroke: theme === 'dark' ? '#333333' : '#E5E7EB' }}
                />
                <YAxis
                  stroke="#888888"
                  tick={{ fill: theme === 'dark' ? '#888888' : '#6B7280', fontSize: 11 }}
                  tickLine={{ stroke: theme === 'dark' ? '#333333' : '#E5E7EB' }}
                  tickFormatter={(val: number) => {
                    if (val === 0) return '₹0';
                    if (Math.abs(val) >= 10000000) return `₹${(val / 10000000).toFixed(1)}Cr`;
                    if (Math.abs(val) >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
                    if (Math.abs(val) >= 1000) return `₹${(val / 1000).toFixed(0)}k`;
                    return `₹${val}`;
                  }}
                />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (active && payload && payload.length) {
                      const rev = Number(payload[0]?.value || 0);
                      const exp = Number(payload[1]?.value || 0);
                      const margin = rev - exp;
                      return (
                        <div className="bg-white dark:bg-[#181818] border border-gray-200 dark:border-[#3A3A3A] p-3 rounded-lg shadow-xl text-xs space-y-1.5 tabular-nums">
                          <div className="font-bold text-gray-900 dark:text-gray-200 border-b border-gray-100 dark:border-[#2E2E2E] pb-1">
                            {label} Financials
                          </div>
                          <div className="flex justify-between items-center space-x-4 text-[#D4AF37]">
                            <span>Revenue:</span>
                            <span className="font-semibold">{formatCurrency(rev)}</span>
                          </div>
                          <div className="flex justify-between items-center space-x-4 text-rose-500 dark:text-[#E57373]">
                            <span>Expenses:</span>
                            <span className="font-semibold">{formatCurrency(exp)}</span>
                          </div>
                          <div className="flex justify-between items-center space-x-4 border-t border-gray-100 dark:border-[#2E2E2E] pt-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                            <span>Net Margin:</span>
                            <span>{formatCurrency(margin)}</span>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="revenue"
                  stroke="#D4AF37"
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#colorRevenue)"
                  name="Revenue"
                />
                <Area
                  type="monotone"
                  dataKey="expenses"
                  stroke="#E57373"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#colorExpenses)"
                  name="Expenses"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Panel 2: Revenue Breakdown */}
        <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/40 transition-all flex flex-col justify-between shadow-sm">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center space-x-2">
                <Receipt className="w-4 h-4 text-[#D4AF37]" />
                <h3 className="text-base font-semibold text-gray-900 dark:text-white">Revenue Breakdown</h3>
              </div>
              <span className="text-[11px] bg-gray-100 dark:bg-[#121212] border border-gray-200 dark:border-[#333333] px-2 py-0.5 rounded-full text-gray-600 dark:text-gray-400 tabular-nums">
                Reconciliation
              </span>
            </div>

            <div className="mt-2 p-3.5 rounded-lg bg-gray-50 dark:bg-[#141414] border border-gray-200 dark:border-[#2A2A2A] space-y-2.5">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-gray-500 dark:text-gray-400 font-semibold">
                  Pre-Tax All-Time Revenue
                </div>
                <div className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
                  {formatCurrency(revenueBreakdown.totalRevenue)}
                </div>
              </div>

              <div className="pt-2 border-t border-gray-200 dark:border-[#262626] space-y-1 text-[11px] text-gray-500 dark:text-gray-400">
                <div className="flex items-center justify-between">
                  <span>Gross Invoiced (incl. GST)</span>
                  <span className="font-semibold text-gray-700 dark:text-gray-300 tabular-nums">
                    {formatCurrency(revenueBreakdown.grossInvoiced)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>GST Component (Pass-Through)</span>
                  <span className="tabular-nums">{formatCurrency(revenueBreakdown.gstAmount)}</span>
                </div>
              </div>
            </div>

            {(() => {
              const total = revenueBreakdown.totalRevenue;
              const clearedPct = total > 0 ? Math.round((revenueBreakdown.clearedRevenue / total) * 100) : 0;
              const unclearedPct = total > 0 ? Math.round((revenueBreakdown.unclearedRevenue / total) * 100) : 0;
              const uninvoicedPct = total > 0 ? Math.max(0, 100 - clearedPct - unclearedPct) : 0;

              return (
                <div className="mt-4 space-y-2">
                  <div className="flex justify-between text-xs tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                      Cleared: {clearedPct}%
                    </span>
                    <span className="text-amber-600 dark:text-amber-400 font-medium">
                      Uncleared: {unclearedPct}%
                    </span>
                    <span className="text-sky-600 dark:text-sky-400 font-medium">
                      Uninvoiced: {uninvoicedPct}%
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-gray-200 dark:bg-[#121212] rounded-full overflow-hidden flex border border-gray-300 dark:border-[#2A2A2A]">
                    <div
                      className="bg-emerald-500 h-full transition-all duration-500"
                      style={{ width: `${clearedPct}%` }}
                    />
                    <div
                      className="bg-[#D4AF37] h-full transition-all duration-500"
                      style={{ width: `${unclearedPct}%` }}
                    />
                    <div
                      className="bg-sky-500 h-full transition-all duration-500"
                      style={{ width: `${uninvoicedPct}%` }}
                    />
                  </div>
                </div>
              );
            })()}

            <div className="mt-4 space-y-2">
              <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-[#181818] border border-gray-200 dark:border-[#2A2A2A] flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500 shadow-sm" />
                  <div>
                    <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">Cleared Revenue</div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400">
                      {revenueBreakdown.paidCount} Paid · {revenueBreakdown.partialCount} Partial · {revenueBreakdown.directIncomesCount} Direct Income{revenueBreakdown.directIncomesCount === 1 ? '' : 's'}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatCurrency(revenueBreakdown.clearedRevenue)}
                  </div>
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-[#181818] border border-gray-200 dark:border-[#2A2A2A] flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="w-2 h-2 rounded-full bg-amber-500 shadow-sm" />
                  <div>
                    <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">Uncleared Revenue</div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400">
                      {revenueBreakdown.pendingCount} Pending / Draft · {revenueBreakdown.partialCount} Partial Bal.
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                    {formatCurrency(revenueBreakdown.unclearedRevenue)}
                  </div>
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-[#181818] border border-dashed border-gray-300 dark:border-[#3A3A3A] flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="w-2 h-2 rounded-full bg-sky-500 shadow-sm" />
                  <div>
                    <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">Uninvoiced Pipeline</div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400">
                      {revenueBreakdown.uninvoicedCount} Project{revenueBreakdown.uninvoicedCount === 1 ? '' : 's'} without Invoice
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                    {formatCurrency(revenueBreakdown.uninvoicedPipeline)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-3 pt-3 border-t border-gray-100 dark:border-[#2A2A2A] space-y-1.5 text-xs text-gray-500 dark:text-gray-400">
            <div className="flex items-center justify-between">
              <span>Project Revenue vs Pre-Tax Billed:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200 tabular-nums">
                {formatCurrency(revenueBreakdown.totalProjectRevenue)} / {formatCurrency(revenueBreakdown.preTaxBilled)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>
                Invoiced Collection Efficiency
                {revenueBreakdown.cancelledCount > 0 ? ` (${revenueBreakdown.cancelledCount} cancelled excl.)` : ''}:
              </span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                {revenueBreakdown.preTaxBilled > 0
                  ? `${Math.round((revenueBreakdown.invoicedClearedPreTax / revenueBreakdown.preTaxBilled) * 100)}% Collected`
                  : 'No Billings'}
              </span>
            </div>
          </div>
        </div>

      </div>

      {/* Interactive 3D-Styled India Map & State Summary Cards */}
      <OverviewIndiaMap
        projects={financialProjects}
        clients={clients}
        theme={theme}
      />

      {/* Outstanding Collections & Sales Follow-Up Modal */}
      <OutstandingCollectionsModal
        isOpen={isCollectionsModalOpen}
        onClose={() => setIsCollectionsModalOpen(false)}
        groups={unpaidCollectionGroups}
      />
    </div>
  );
});

export default OverviewDashboard;
