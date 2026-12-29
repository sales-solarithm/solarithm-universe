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
  Trophy,
  Award,
  Star,
  Crown,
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
  toTitleCase,
  formatIndianName,
  safeNumber,
  createInvoiceProjectIndex,
  findMatchingInvoicesIndexed,
  resolveProjectPaymentStatusIndexed,
} from '@/src/lib/projectUtils';

interface OverviewDashboardProps {
  financialProjects: any[];
  filteredFinancialProjects: any[];
  operationalExpenses: any[];
  operationalIncomes: any[];
  clients: any[];
  salaryHistory: any[];
  invoices: any[];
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
  pendingApprovalsCount,
  selectedMonth,
  selectedYear,
  selectedMonthShortName,
  theme,
  onNavigateToApprovals,
  renderTimeFilterControls,
  getEmployeeName,
}: OverviewDashboardProps) {
  const [expensePeriod, setExpensePeriod] = useState<'monthly' | 'quarterly' | 'yearly' | 'all'>('monthly');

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

  const currentYearNum = new Date().getFullYear();
  const currentQuarterNum = Math.floor(new Date().getMonth() / 3) + 1;

  const strictlyActiveMonth = useMemo(() => {
    return selectedMonth !== 'all' ? Number(selectedMonth) : new Date().getMonth();
  }, [selectedMonth]);

  const strictlyActiveYear = useMemo(() => {
    return selectedYear !== 'all' ? Number(selectedYear) : new Date().getFullYear();
  }, [selectedYear]);

  const strictlyActiveMonthName = useMemo(() => {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return monthNames[strictlyActiveMonth] || 'Active Month';
  }, [strictlyActiveMonth]);

  // Strictly compute expenses for the active month (project commissions + operational expenses + base payroll)
  const strictlyActiveMonthExpenses = useMemo(() => {
    const now = new Date();
    const fallbackYear = now.getFullYear();
    const fallbackMonth = now.getMonth();

    let monthCommissions = 0;
    (financialProjects || []).forEach((proj: any) => {
      const d = parseSafeDate(getProjectDate(proj));
      if (!d) return;
      if (d.getFullYear() === strictlyActiveYear && d.getMonth() === strictlyActiveMonth) {
        const desComm = safeNumber(proj.designerCommission);
        const salesComm = safeNumber(proj.salesCommission);
        monthCommissions += safeNumber(proj.totalCommissionExpense ?? (desComm + salesComm));
      }
    });

    let monthOpExpenses = 0;
    (operationalExpenses || []).forEach((exp: any) => {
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

      const amount = safeNumber(exp.amount ?? exp.total ?? exp.value ?? exp.cost ?? 0);
      if (amount <= 0) return;

      const d = parseSafeDate(exp.date || exp.expenseDate || exp.createdAt || exp.timestamp);
      const expYear = d ? d.getFullYear() : fallbackYear;
      const expMonth = d ? d.getMonth() : fallbackMonth;
      if (expYear === strictlyActiveYear && expMonth === strictlyActiveMonth) {
        monthOpExpenses += amount;
      }
    });

    let monthPayroll = 0;
    (salaryHistory || []).forEach((rec: any) => {
      const basic = safeNumber(rec.basicPay ?? rec.earnings?.basic ?? rec.baseSalary ?? rec.basicSalary);
      const allowances =
        safeNumber(rec.allowances ?? rec.earnings?.allowances ?? rec.earnings?.otherAllowance ?? rec.earnings?.othAllow ?? 0) +
        safeNumber(rec.earnings?.hra ?? 0) +
        safeNumber(rec.earnings?.conveyance ?? 0) +
        safeNumber(rec.earnings?.da ?? 0);
      const bonus = safeNumber(rec.bonus ?? rec.earnings?.bonus ?? 0);
      let nonCommPayroll = basic + allowances + bonus;

      if (nonCommPayroll === 0 && (rec.gross || rec.grossEarnings || rec.grossSalary || rec.netPayable || rec.net)) {
        const gross = safeNumber(rec.gross ?? rec.grossEarnings ?? rec.grossSalary ?? rec.netPayable ?? rec.net);
        const comm = safeNumber(rec.earnings?.incentive ?? rec.commissions ?? rec.incentive ?? 0);
        nonCommPayroll = Math.max(0, gross - comm);
      }

      if (nonCommPayroll <= 0) return;

      const d = parseSafeDate(rec.paymentDate || rec.date || rec.createdAt || rec.timestamp);
      let rYear = d ? d.getFullYear() : strictlyActiveYear;
      let rMonth = d ? d.getMonth() : strictlyActiveMonth;

      if (rec.year && !isNaN(Number(rec.year))) {
        rYear = Number(rec.year);
      } else if (rec.fy || rec.financialYear) {
        const fyStr = String(rec.fy || rec.financialYear);
        const m = fyStr.match(/(\d{4})/);
        if (m) rYear = parseInt(m[1], 10);
      }

      if (rec.month !== undefined && rec.month !== null) {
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

      if (rYear === strictlyActiveYear && rMonth === strictlyActiveMonth) {
        monthPayroll += nonCommPayroll;
      }
    });

    return monthCommissions + monthOpExpenses + monthPayroll;
  }, [financialProjects, operationalExpenses, salaryHistory, strictlyActiveYear, strictlyActiveMonth]);

  const currentExpenseValue = useMemo(() => {
    switch (expensePeriod) {
      case 'monthly':
        return {
          value: strictlyActiveMonthExpenses,
          label: `${strictlyActiveMonthName} Expenses`,
        };
      case 'quarterly':
        return {
          value: financialMetrics.quarterlyExpenses > 0 ? financialMetrics.quarterlyExpenses : financialMetrics.periodExpenses,
          label: `Q${currentQuarterNum} Expenses`,
        };
      case 'yearly':
        return {
          value: financialMetrics.yearlyExpenses,
          label: `${selectedYear !== 'all' ? selectedYear : currentYearNum} Expenses`,
        };
      case 'all':
      default:
        return {
          value: financialMetrics.totalExpensesAllTime,
          label: 'All-Time Expenses',
        };
    }
  }, [expensePeriod, strictlyActiveMonthExpenses, strictlyActiveMonthName, financialMetrics, currentQuarterNum, selectedYear, currentYearNum]);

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
    const currentYear = new Date().getFullYear();
    const targetYear = selectedYear !== 'all' ? Number(selectedYear) : currentYear;

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthMap: Record<number, { revenue: number; expenses: number }> = {};
    for (let i = 0; i < 12; i++) {
      monthMap[i] = { revenue: 0, expenses: 0 };
    }

    financialProjects.forEach((p) => {
      const d = getProjectDate(p);
      const projYear = d ? d.getFullYear() : currentYear;
      const projMonth = d ? d.getMonth() : 0;

      if (selectedYear === 'all' || projYear === targetYear) {
        const cost = safeNumber(p.calculatedCost ?? p.cost ?? p.amount);
        const exp = safeNumber(
          p.totalCommissionExpense ?? safeNumber(p.designerCommission) + safeNumber(p.salesCommission)
        );

        monthMap[projMonth].revenue += cost;
        monthMap[projMonth].expenses += exp;
      }
    });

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

      const d = parseSafeDate(exp.date || exp.expenseDate || exp.createdAt || exp.timestamp);
      const expYear = d ? d.getFullYear() : currentYear;
      const expMonth = d ? d.getMonth() : 0;

      if (selectedYear === 'all' || expYear === targetYear) {
        monthMap[expMonth].expenses += amount;
      }
    });

    operationalIncomes.forEach((inc: any) => {
      if (inc.linkedInvoiceId || inc.invoiceId) return;
      const amount = Number(inc.amount) || Number(inc.total) || Number(inc.value) || 0;
      if (amount <= 0) return;

      const d = parseSafeDate(inc.date || inc.incomeDate || inc.createdAt || inc.timestamp);
      const incYear = d ? d.getFullYear() : currentYear;
      const incMonth = d ? d.getMonth() : 0;

      if (selectedYear === 'all' || incYear === targetYear) {
        monthMap[incMonth].revenue += amount;
      }
    });

    return monthNames.map((name, index) => ({
      name,
      revenue: monthMap[index].revenue,
      expenses: monthMap[index].expenses,
    }));
  }, [financialProjects, operationalExpenses, operationalIncomes, selectedYear]);

  // Performance Rankings Engine: Last Month (Preceding Cycle N-1) vs All-Time
  const performanceRankings = useMemo(() => {
    const now = new Date();
    const prevCycleDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastCycleYear = prevCycleDate.getFullYear();
    const lastCycleMonthIndex = prevCycleDate.getMonth();
    const monthShortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const lastCycleMonthName = monthShortNames[lastCycleMonthIndex];

    const lastMonthClientMap: Record<string, { name: string; revenue: number; projectCount: number }> = {};
    const allTimeClientMap: Record<string, { name: string; revenue: number; projectCount: number }> = {};

    financialProjects.forEach((p) => {
      const d = getProjectDate(p);
      const projYear = d ? d.getFullYear() : now.getFullYear();
      const projMonth = d ? d.getMonth() : 0;
      const cost = safeNumber(p.calculatedCost ?? p.cost ?? p.amount);
      const clientName = p.clientName || p.matchedClient?.companyName || 'Unknown Client';

      if (!allTimeClientMap[clientName]) {
        allTimeClientMap[clientName] = { name: clientName, revenue: 0, projectCount: 0 };
      }
      allTimeClientMap[clientName].revenue += cost;
      allTimeClientMap[clientName].projectCount += 1;

      if (projYear === lastCycleYear && projMonth === lastCycleMonthIndex) {
        if (!lastMonthClientMap[clientName]) {
          lastMonthClientMap[clientName] = { name: clientName, revenue: 0, projectCount: 0 };
        }
        lastMonthClientMap[clientName].revenue += cost;
        lastMonthClientMap[clientName].projectCount += 1;
      }
    });

    let lastMonthTopClient = { name: 'None', revenue: 0, projectCount: 0 };
    Object.values(lastMonthClientMap).forEach((item) => {
      if (item.revenue > lastMonthTopClient.revenue || (lastMonthTopClient.name === 'None' && item.projectCount > 0)) {
        lastMonthTopClient = item;
      }
    });

    let allTimeStarClient = { name: 'None', revenue: 0, projectCount: 0 };
    Object.values(allTimeClientMap).forEach((item) => {
      if (item.revenue > allTimeStarClient.revenue || (allTimeStarClient.name === 'None' && item.projectCount > 0)) {
        allTimeStarClient = item;
      }
    });

    const lastMonthPerformerMap: Record<
      string,
      { name: string; email: string; role: string; totalEarned: number; projectCount: number }
    > = {};
    const allTimePerformerMap: Record<
      string,
      { name: string; email: string; role: string; totalEarned: number; projectCount: number }
    > = {};

    const recordPerformerCommission = (
      email: string | undefined | null,
      amount: number,
      isLastMonth: boolean,
      role: string
    ) => {
      if (!email || amount <= 0) return;
      const cleanEmail = email.trim().toLowerCase();
      const empName = formatIndianName(getEmployeeName(email));

      if (!allTimePerformerMap[cleanEmail]) {
        allTimePerformerMap[cleanEmail] = {
          name: empName,
          email: cleanEmail,
          role,
          totalEarned: 0,
          projectCount: 0,
        };
      }
      allTimePerformerMap[cleanEmail].totalEarned += amount;
      allTimePerformerMap[cleanEmail].projectCount += 1;

      if (isLastMonth) {
        if (!lastMonthPerformerMap[cleanEmail]) {
          lastMonthPerformerMap[cleanEmail] = {
            name: empName,
            email: cleanEmail,
            role,
            totalEarned: 0,
            projectCount: 0,
          };
        }
        lastMonthPerformerMap[cleanEmail].totalEarned += amount;
        lastMonthPerformerMap[cleanEmail].projectCount += 1;
      }
    };

    financialProjects.forEach((p) => {
      const d = getProjectDate(p);
      const projYear = d ? d.getFullYear() : now.getFullYear();
      const projMonth = d ? d.getMonth() : now.getMonth();
      const isLastMonth = projYear === lastCycleYear && projMonth === lastCycleMonthIndex;

      const desComm = safeNumber(p.designerCommission);
      const salesComm = safeNumber(p.salesCommission);
      const designerEmail = p.designerEmail;
      const salesPersonEmail = p.salesPersonEmail || p.matchedClient?.salesPersonEmail;

      if (designerEmail && desComm > 0) {
        recordPerformerCommission(designerEmail, desComm, isLastMonth, 'Designer');
      }
      if (salesPersonEmail && salesComm > 0) {
        recordPerformerCommission(salesPersonEmail, salesComm, isLastMonth, 'Sales');
      }
    });

    if (salaryHistory.length > 0) {
      salaryHistory.forEach((rec: any) => {
        const empEmail = rec.employeeEmail || rec.email || rec.employeeId;
        const comm = safeNumber(rec.incentive ?? rec.commission);
        if (empEmail && comm > 0) {
          let recYear = now.getFullYear();
          let recMonth = now.getMonth();
          const d = parseSafeDate(rec.createdAt || rec.date || rec.generatedAt);
          if (d) {
            recYear = d.getFullYear();
            recMonth = d.getMonth();
          }
          if (rec.year) recYear = Number(rec.year);
          if (rec.month !== undefined) {
            if (typeof rec.month === 'number') recMonth = rec.month;
            else if (typeof rec.month === 'string') {
              const parsedM = parseInt(rec.month, 10);
              if (!isNaN(parsedM)) recMonth = parsedM;
              else {
                const monthNames = [
                  'january', 'february', 'march', 'april', 'may', 'june',
                  'july', 'august', 'september', 'october', 'november', 'december',
                ];
                const idx = monthNames.indexOf(rec.month.toLowerCase().trim());
                if (idx !== -1) recMonth = idx;
              }
            }
          }
          const isLastMonth = recYear === lastCycleYear && recMonth === lastCycleMonthIndex;
          recordPerformerCommission(empEmail, comm, isLastMonth, rec.role || 'Consultant');
        }
      });
    }

    const rankedLastMonthPerformers = Object.values(lastMonthPerformerMap).sort((a, b) => b.totalEarned - a.totalEarned);
    const rankedAllTimePerformers = Object.values(allTimePerformerMap).sort((a, b) => b.totalEarned - a.totalEarned);

    return {
      lastCycleMonthName,
      lastCycleYear,
      lastMonthTopClient,
      allTimeStarClient,
      lastMonthTopPerformer: rankedLastMonthPerformers[0] || null,
      allTimeTopPerformer: rankedAllTimePerformers[0] || null,
    };
  }, [financialProjects, salaryHistory, getEmployeeName]);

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
        {/* 1. Projects & Clients */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Projects
            </span>
            <div className="p-2 rounded-lg bg-gray-100 dark:bg-[#121212] text-[#D4AF37]">
              <FolderKanban className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline space-x-2">
              <span className="text-2xl font-bold text-gray-900 dark:text-white">
                {financialMetrics.totalProjectsCount}
              </span>
              <span className="text-xs text-gray-500 dark:text-gray-400">Projects</span>
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Approved Clients:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200">
                {financialMetrics.totalApprovedClients}
              </span>
            </div>
          </div>
        </div>

        {/* 2. Monthly / Selected Period Revenue */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              {selectedMonth !== 'all' ? `${selectedMonthShortName} Revenue` : 'Selected Period Revenue'}
            </span>
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {formatCurrency(financialMetrics.periodRevenue)}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Run Rate:</span>
              <span className="font-medium text-gray-700 dark:text-gray-300">
                {financialMetrics.periodRevenue > 0 ? 'Active' : 'No billings'}
              </span>
            </div>
          </div>
        </div>

        {/* 3. Yearly Revenue */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              {selectedYear !== 'all' ? `${selectedYear} YTD Revenue` : 'All-Time Revenue'}
            </span>
            <div className="p-2 rounded-lg bg-gray-100 dark:bg-[#121212] text-[#D4AF37]">
              <DollarSign className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
              {formatCurrency(
                selectedYear !== 'all' ? financialMetrics.yearlyRevenue : financialMetrics.totalRevenueAllTime
              )}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>All-Time Total:</span>
              <span className="tabular-nums text-gray-700 dark:text-gray-300">
                {formatCurrency(financialMetrics.totalRevenueAllTime)}
              </span>
            </div>
          </div>
        </div>

        {/* 4. Total Expenses with Toggle (Strictly Active Month calculation for M) */}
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
            <div className="mt-2 flex items-center space-x-1 border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              {(['monthly', 'quarterly', 'yearly', 'all'] as const).map((period) => (
                <button
                  key={period}
                  onClick={() => setExpensePeriod(period)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors uppercase cursor-pointer ${
                    expensePeriod === period
                      ? 'bg-[#D4AF37] text-black font-bold'
                      : 'bg-gray-100 dark:bg-[#121212] text-gray-600 dark:text-gray-400 hover:text-black dark:hover:text-white'
                  }`}
                >
                  {period === 'monthly' ? 'M' : period === 'quarterly' ? 'Q' : period === 'yearly' ? 'Y' : 'All'}
                </button>
              ))}
              <span className="text-[10px] text-gray-500 ml-auto truncate pl-1 font-medium">
                {currentExpenseValue.label}
              </span>
            </div>
          </div>
        </div>

        {/* 5. Net Profit / Loss */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              {selectedMonth !== 'all'
                ? `Net Profit (${selectedMonthShortName})`
                : selectedYear !== 'all'
                  ? `Net Profit (${selectedYear} YTD)`
                  : 'Net Profit (All-Time)'}
            </span>
            <div
              className={`p-2 rounded-lg ${
                financialMetrics.netProfitPeriod >= 0
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
              }`}
            >
              <Scale className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div
              className={`text-2xl font-bold tabular-nums ${
                financialMetrics.netProfitPeriod >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(financialMetrics.netProfitPeriod)}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Status:</span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                  financialMetrics.netProfitPeriod >= 0
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                }`}
              >
                {financialMetrics.netProfitPeriod >= 0 ? 'Profitable' : 'Net Loss'}
              </span>
            </div>
          </div>
        </div>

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

        {/* 7. Avg Cost per Project */}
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
            <div className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">
              {formatCurrency(financialMetrics.avgCostPerProject)}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Across Projects:</span>
              <span className="tabular-nums text-gray-700 dark:text-gray-300">
                {financialMetrics.totalProjectsCount} Total
              </span>
            </div>
          </div>
        </div>

        {/* 8. Outstanding Receivables */}
        <div className="bg-white dark:bg-[#1E1E1E] border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 rounded-xl p-4 transition-all shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Outstanding Receivables
            </span>
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2">
            <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
              {formatCurrency(invoiceMetrics.outstandingReceivables)}
            </div>
            <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between border-t border-gray-100 dark:border-[#2A2A2A] pt-2">
              <span>Pending Receivables:</span>
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                {invoiceMetrics.outstandingCount} Unpaid
              </span>
            </div>
          </div>
        </div>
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
                12-Month Revenue & Commission Expense Comparison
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
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={260}>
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

        {/* Panel 3: Performance Rankings - 4 Dedicated Cards */}
        <div className="lg:col-span-3 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Card 1: Top Client (Best of Last Month N-1) */}
          <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 transition-all shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2.5">
                  <div className="p-2 rounded-lg bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/30">
                    <Trophy className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D4AF37]">
                      Top Client
                    </span>
                    <h4 className="text-xs text-gray-500 dark:text-gray-400">
                      Best of Last Month ({performanceRankings.lastCycleMonthName})
                    </h4>
                  </div>
                </div>
                <span className="text-[10px] bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full text-amber-600 dark:text-amber-400 tabular-nums font-semibold">
                  Cycle N-1
                </span>
              </div>

              <div className="mt-2">
                <div
                  className="text-base font-bold text-gray-900 dark:text-white tracking-wide truncate"
                  title={performanceRankings.lastMonthTopClient.name}
                >
                  {toTitleCase(performanceRankings.lastMonthTopClient.name)}
                </div>
                <div className="mt-2 flex items-baseline space-x-2">
                  <span className="text-xl font-bold text-[#D4AF37] tabular-nums">
                    {formatCurrency(performanceRankings.lastMonthTopClient.revenue)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">Settled Revenue</span>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-[#2A2A2A] flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>Projects Delivered:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200 tabular-nums">
                {performanceRankings.lastMonthTopClient.projectCount}{' '}
                {performanceRankings.lastMonthTopClient.projectCount === 1 ? 'Project' : 'Projects'}
              </span>
            </div>
          </div>

          {/* Card 2: All-Time Star Client */}
          <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 transition-all shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2.5">
                  <div className="p-2 rounded-lg bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/30">
                    <Award className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D4AF37]">
                      Star Client
                    </span>
                    <h4 className="text-xs text-gray-500 dark:text-gray-400">All-Time Star Account</h4>
                  </div>
                </div>
                <span className="text-[10px] bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full text-emerald-600 dark:text-emerald-400 tabular-nums font-semibold">
                  All-Time #1
                </span>
              </div>

              <div className="mt-2">
                <div
                  className="text-base font-bold text-gray-900 dark:text-white tracking-wide truncate"
                  title={performanceRankings.allTimeStarClient.name}
                >
                  {toTitleCase(performanceRankings.allTimeStarClient.name)}
                </div>
                <div className="mt-2 flex items-baseline space-x-2">
                  <span className="text-xl font-bold text-[#D4AF37] tabular-nums">
                    {formatCurrency(performanceRankings.allTimeStarClient.revenue)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">Lifetime Revenue</span>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-[#2A2A2A] flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>Lifetime Projects:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200 tabular-nums">
                {performanceRankings.allTimeStarClient.projectCount}{' '}
                {performanceRankings.allTimeStarClient.projectCount === 1 ? 'Project' : 'Projects'}
              </span>
            </div>
          </div>

          {/* Card 3: Top Performer (Best of Last Month N-1) */}
          <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 transition-all shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2.5">
                  <div className="p-2 rounded-lg bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/30">
                    <Star className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D4AF37]">
                      Top Performer
                    </span>
                    <h4 className="text-xs text-gray-500 dark:text-gray-400">
                      Best of Last Month ({performanceRankings.lastCycleMonthName})
                    </h4>
                  </div>
                </div>
                <span className="text-[10px] bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full text-amber-600 dark:text-amber-400 tabular-nums font-semibold">
                  {performanceRankings.lastMonthTopPerformer?.role || 'Top Earner'}
                </span>
              </div>

              <div className="mt-2">
                <div className="text-base font-bold text-gray-900 dark:text-white tracking-wide truncate">
                  {performanceRankings.lastMonthTopPerformer
                    ? formatIndianName(performanceRankings.lastMonthTopPerformer.name)
                    : 'No Commissions Logged'}
                </div>
                <div className="mt-2 flex items-baseline space-x-2">
                  <span className="text-xl font-bold text-[#D4AF37] tabular-nums">
                    {formatCurrency(performanceRankings.lastMonthTopPerformer?.totalEarned || 0)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    Earned in {performanceRankings.lastCycleMonthName}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-[#2A2A2A] flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>Monthly Deliverables:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200 tabular-nums">
                {performanceRankings.lastMonthTopPerformer?.projectCount || 0} Projects
              </span>
            </div>
          </div>

          {/* Card 4: All-Time Top Performer */}
          <div className="bg-white dark:bg-[#1E1E1E] rounded-xl p-5 border border-gray-200 dark:border-[#333333] hover:border-[#D4AF37]/60 transition-all shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2.5">
                  <div className="p-2 rounded-lg bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/30">
                    <Crown className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D4AF37]">
                      Top Performer
                    </span>
                    <h4 className="text-xs text-gray-500 dark:text-gray-400">All-Time Top Performer</h4>
                  </div>
                </div>
                <span className="text-[10px] bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-full text-emerald-600 dark:text-emerald-400 tabular-nums font-semibold">
                  {performanceRankings.allTimeTopPerformer?.role || 'Lifetime MVP'}
                </span>
              </div>

              <div className="mt-2">
                <div className="text-base font-bold text-gray-900 dark:text-white tracking-wide truncate">
                  {performanceRankings.allTimeTopPerformer
                    ? formatIndianName(performanceRankings.allTimeTopPerformer.name)
                    : 'No Commissions Logged'}
                </div>
                <div className="mt-2 flex items-baseline space-x-2">
                  <span className="text-xl font-bold text-[#D4AF37] tabular-nums">
                    {formatCurrency(performanceRankings.allTimeTopPerformer?.totalEarned || 0)}
                  </span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">Lifetime Payout</span>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100 dark:border-[#2A2A2A] flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>Lifetime Projects:</span>
              <span className="font-semibold text-gray-800 dark:text-gray-200 tabular-nums">
                {performanceRankings.allTimeTopPerformer?.projectCount || 0} Total Projects
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

export default OverviewDashboard;
