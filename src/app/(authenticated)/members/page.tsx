'use client';
export const dynamic = 'force-dynamic';
import { useState, useMemo, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { formatCurrency, formatDate, formatDateTime, formatPeriodMonth } from '@/lib/format';
import { latestDuePeriod, normalizePeriod, shouldHideFromFeeHistory, shouldOmitUnpaidCycle, calculateCycleAttendance } from '@/lib/fee-periods';
import { useRole } from '@/hooks/use-role';
import { useCurrentUser } from '@/hooks/use-session';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Users, Plus, Search, Loader2, Pencil, Wallet, CalendarDays, CalendarPlus, CalendarCheck, Zap, Camera, RefreshCw, X, User, Megaphone, Trash2, CheckSquare, Square, AlertTriangle, Send, CreditCard, Receipt, BookmarkPlus, Bookmark, PhoneCall, CheckCircle2, Play, SkipForward, RotateCcw, Edit3, Save, MessageSquare, Clock, Check, XCircle, AlertCircle, ShieldAlert, Upload, ZoomIn, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Fingerprint } from 'lucide-react';
import { PhotoPreviewDialog } from '@/components/ui/photo-preview-dialog';
import { normalizeImageSrc, compressImageFile, compressDataUrl } from '@/lib/image-utils';
import { ensureMemberPhotoUrl } from '@/lib/member-photo';
import { toast } from 'sonner';
import { UpdateRecordedPaymentButton } from '@/components/fees/update-recorded-payment';
import { isMemberAssignedToStaff, embedStaffIdsInNotes, stripStaffIdsFromNotes, getAssignedStaffIds } from '@/lib/staff-assignments';
import { PAYMENT_METHODS } from '@/lib/constants';

interface MessageTemplate {
  id: string;
  title: string;
  message: string;
}

interface Trainer {
  id: string;
  name: string;
  phone: string | null;
  specialization: string | null;
}

interface Profile {
  id: string;
  full_name: string;
  email: string | null;
  role: string;
}

interface MemberPendingEdit {
  id: string;
  member_id: string;
  requested_by: string;
  status: 'pending' | 'approved' | 'rejected';
  changes: Record<string, any>;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface Member {
  id: string;
  member_number: string | null;
  full_name: string;
  gender: string | null;
  phone: string | null;
  cnic: string | null;
  age: number | null;
  join_date: string;
  tenure_months?: number | null;
  monthly_fee: number;
  training_fees: number;
  admission_fee?: number | null;
  trainer_id: string | null;
  amount_paid: number;
  active: boolean;
  notes: string | null;
  photo_url: string | null;
  created_at: string;
  assigned_staff_id: string | null;
  assigned_staff_ids?: string[] | null;
  created_by?: string | null;
}

interface FeeRecord {
  id: string;
  member_id: string;
  period_month: string;
  period_end?: string;
  amount: number;
  amount_paid: number;
  discount: number;
  paid: boolean;
  paid_at: string | null;
  payment_method: string | null;
  collected_by?: string | null;
  status?: string;
  period_year?: number;
}

// Helper: compare member numbers in natural ascending numerical order (1, 2, 3, ... 10, ...)
function compareMemberNumbers(a: Member, b: Member): number {
  const numA = parseInt((a.member_number || '').trim(), 10);
  const numB = parseInt((b.member_number || '').trim(), 10);

  const hasNumA = !isNaN(numA) && numA > 0;
  const hasNumB = !isNaN(numB) && numB > 0;

  if (hasNumA && hasNumB) {
    if (numA !== numB) return numA - numB;
    return (a.member_number || '').localeCompare(b.member_number || '');
  }

  // Numbered members appear before unnumbered ones
  if (hasNumA && !hasNumB) return -1;
  if (!hasNumA && hasNumB) return 1;

  // Fallback natural string comparison
  const strA = (a.member_number || '').trim();
  const strB = (b.member_number || '').trim();
  if (strA && strB) return strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
  if (strA && !strB) return -1;
  if (!strA && strB) return 1;

  return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
}

// Helper: generate pagination page numbers with ellipses
function getPageNumbers(currentPage: number, totalPages: number): (number | string)[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const pages: (number | string)[] = [1];

  if (currentPage > 3) {
    pages.push('...');
  }

  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);

  for (let i = start; i <= end; i++) {
    pages.push(i);
  }

  if (currentPage < totalPages - 2) {
    pages.push('...');
  }

  pages.push(totalPages);
  return pages;
}

// Helper: extract admission fee from member (checks direct column or fallback notes tag)
function getMemberAdmissionFee(member?: Partial<Member> | null): number {
  if (!member) return 0;
  if (member.admission_fee != null && !isNaN(Number(member.admission_fee))) {
    return Number(member.admission_fee);
  }
  if (member.notes && member.notes.includes('[ADMISSION_FEE:')) {
    const match = member.notes.match(/\[ADMISSION_FEE:([0-9.]+)\]/);
    if (match && match[1]) {
      const parsed = Number(match[1]);
      if (!isNaN(parsed)) return parsed;
    }
  }
  return 0;
}

// Helper: embed admission fee in notes tag for database fallback compatibility
function embedAdmissionFeeInNotes(notes: string | null | undefined, fee: number): string {
  const clean = stripAdmissionFeeFromNotes(notes);
  if (!fee || fee <= 0) return clean;
  const tag = `[ADMISSION_FEE:${fee}]`;
  return clean ? `${clean}\n${tag}` : tag;
}

// Helper: strip admission fee tag from notes
function stripAdmissionFeeFromNotes(notes: string | null | undefined): string {
  if (!notes) return '';
  return notes.replace(/\[ADMISSION_FEE:[^\]]*\]/g, '').trim();
}

// Helper: clean notes of both staff assignment and admission fee internal tags
function cleanNotes(notes: string | null | undefined): string {
  return stripAdmissionFeeFromNotes(stripStaffIdsFromNotes(notes));
}

// Helper: check if a member matches Member #155 (by member_number, id, or number tag)
function isMember155Match(m?: any): boolean {
  if (!m) return false;
  const num = String(m.member_number ?? '').replace(/\D/g, '');
  const id = String(m.id ?? '').replace(/\D/g, '');
  const rawNum = String(m.member_number ?? '').trim();
  const rawId = String(m.id ?? '').trim();
  return num === '155' || id === '155' || rawNum === '155' || rawId === '155';
}

// Helper: synchronize fee records for a member across their tenure periods
async function syncMemberFeeRecords(
  memberId: string,
  joinDateStr: string,
  tenureMonths: number,
  totalPayableForTenure: number,
  paidAmount: number,
  admissionFee: number = 0,
  collectedBy?: string | null
) {
  const safeJoinDate = joinDateStr || new Date().toISOString().slice(0, 10);
  const [jYear, jMonth, jDay] = safeJoinDate.split('-').map(Number);
  const joinDay = jDay || 1;
  const tenure = Math.max(1, tenureMonths || 1);

  const tenureRecords = [];
  let remainingPaid = Math.max(0, paidAmount);

  for (let i = 0; i < tenure; i++) {
    const targetMonthDate = new Date(jYear, jMonth - 1 + i, 1);
    const pYear = targetMonthDate.getFullYear();
    const pMonth = targetMonthDate.getMonth() + 1;
    const periodMonth = `${pYear}-${String(pMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(pYear, pMonth, 0).getDate();
    const periodEnd = `${pYear}-${String(pMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    const baseAmount = (i === tenure - 1)
      ? (totalPayableForTenure - (Math.floor(totalPayableForTenure / tenure) * (tenure - 1)))
      : Math.floor(totalPayableForTenure / tenure);

    // Admission fee is a ONE-TIME charge added only to the first period (i === 0)
    const recordAmount = i === 0 ? (baseAmount + (admissionFee || 0)) : baseAmount;

    const recordPaid = Math.min(remainingPaid, recordAmount);
    remainingPaid = Math.max(0, remainingPaid - recordPaid);
    const isRecordPaid = recordPaid >= recordAmount && recordAmount > 0;

    const billingDay = Math.min(joinDay, lastDay);
    const paidAtDate = new Date(pYear, pMonth - 1, billingDay, 12, 0, 0);
    const paidAtIso = paidAtDate.toISOString();

    tenureRecords.push({
      member_id: memberId,
      amount: recordAmount,
      amount_paid: recordPaid,
      discount: 0,
      period_month: periodMonth,
      period_end: periodEnd,
      paid: isRecordPaid,
      paid_at: recordPaid > 0 ? paidAtIso : null,
      payment_method: 'cash',
      collected_by: isRecordPaid ? (collectedBy || null) : null,
    });
  }

  // Upsert the tenure records
  if (tenureRecords.length > 0) {
    const { error: upsertErr } = await supabase
      .from('fee_records')
      .upsert(tenureRecords, { onConflict: 'member_id,period_month' });
    if (upsertErr) {
      console.error('Failed to sync tenure fee records:', upsertErr);
    }
  }

  const lastTenureDate = new Date(jYear, jMonth - 1 + tenure - 1, 1);
  const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
  // Delete records strictly before the member's join date month
  if (tenureRecords.length > 0) {
    const firstPeriodMonth = tenureRecords[0].period_month;
    await supabase
      .from('fee_records')
      .delete()
      .eq('member_id', memberId)
      .lt('period_month', firstPeriodMonth);
  }

  // A 3-month plan is 3 cycles. Remove the next unpaid cycle (1 Jan – 1 Feb).
  if (tenure > 1) {
    await supabase
      .from('fee_records')
      .delete()
      .eq('member_id', memberId)
      .gt('period_month', lastTenurePeriod)
      .eq('paid', false)
      .is('collected_by', null);
  } else {
    // For 1-month plans, ensure any subsequent unpaid cycles match the member's recurring rate
    const recurringRate = Math.floor(totalPayableForTenure / tenure);
    if (recurringRate > 0) {
      const { data: subsequentUnpaid } = await supabase
        .from('fee_records')
        .select('id, amount, amount_paid')
        .eq('member_id', memberId)
        .eq('paid', false)
        .gt('period_month', lastTenurePeriod);

      if (subsequentUnpaid && subsequentUnpaid.length > 0) {
        const idsToFix = subsequentUnpaid
          .filter((r: any) => Number(r.amount_paid || 0) === 0 && Number(r.amount) !== recurringRate)
          .map((r: any) => r.id);
        if (idsToFix.length > 0) {
          await supabase
            .from('fee_records')
            .update({ amount: recurringRate })
            .in('id', idsToFix);
        }
      }
    }
  }
}

function isUnpaidFee(fee: { paid?: boolean | null; status?: string | null; amount_paid?: number | string | null }): boolean {
  const paid = fee.paid ?? fee.status === 'paid';
  return !paid && Number(fee.amount_paid || 0) === 0;
}

// Helper: get current month as YYYY-MM-01
function getCurrentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

// Helper: get all months from join_date to current month
function getMonthsBetween(joinDate: string): string[] {
  const months: string[] = [];
  if (!joinDate) return months;
  const [jY, jM] = joinDate.split('-').map(Number);
  if (!jY || !jM) return months;
  let cursor = new Date(jY, jM - 1, 1);
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), 1);

  while (cursor <= end) {
    const y = cursor.getFullYear();
    const m = cursor.getMonth() + 1;
    months.push(`${y}-${String(m).padStart(2, '0')}-01`);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
}


// Helper: compute the next fee due date raw string (YYYY-MM-DD) based on join_date and paid fee records
function getMemberNextDueDateRaw(m: Member, feeRecords?: FeeRecord[]): string | null {
  if (!m.join_date) return null;
  const [jYear, jMonth, jDay] = m.join_date.split('-').map(Number);
  const joinDay = jDay || 1;

  const records = (feeRecords || []).filter(fr => fr.member_id === m.id);
  const paidRecords = records.filter(fr => fr.paid || (Number(fr.amount_paid) >= Number(fr.amount) && Number(fr.amount) > 0));

  const tenure = Math.max(1, Number(m.tenure_months) || 1);
  const monthlyRate = Number(m.monthly_fee) || 0;
  const trainingFee = Number(m.training_fees) || 0;
  const totalFee = monthlyRate + trainingFee;
  const totalTenureFee = monthlyRate * tenure + trainingFee;
  const memberPaid = Number(m.amount_paid) || 0;
  const isTenurePaid = tenure > 1 && (memberPaid >= totalTenureFee || memberPaid >= totalFee) && totalFee > 0;

  let latestPeriod: string | null = null;

  if (paidRecords.length > 0) {
    const sorted = [...paidRecords].sort((a, b) => (a.period_month || '').localeCompare(b.period_month || ''));
    latestPeriod = sorted[sorted.length - 1]?.period_month || null;
  }

  if (isTenurePaid && jYear && jMonth) {
    const lastTenureDate = new Date(jYear, jMonth - 1 + tenure - 1, 1);
    const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
    if (!latestPeriod || lastTenurePeriod > latestPeriod) {
      latestPeriod = lastTenurePeriod;
    }
  }

  if (!latestPeriod) {
    return m.join_date;
  }

  const [lYear, lMonth] = latestPeriod.split('-').map(Number);
  // Month following latest paid period
  const nextMonthDate = new Date(lYear, lMonth, 1); // lMonth is 1-indexed, so Date(lYear, lMonth, 1) is month + 1
  const nextYear = nextMonthDate.getFullYear();
  const nextMonth = nextMonthDate.getMonth() + 1;
  const daysInNextMonth = new Date(nextYear, nextMonth, 0).getDate();
  const billingDay = Math.min(joinDay, daysInNextMonth);
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(billingDay).padStart(2, '0')}`;
}

// Helper: compute the next fee due date based on join_date and paid fee records
function getMemberNextDueDate(m: Member, feeRecords?: FeeRecord[]): string {
  const raw = getMemberNextDueDateRaw(m, feeRecords);
  return raw ? formatDate(raw) : '—';
}

export interface AdvancePeriod {
  period_month: string;
  period_end: string;
  amount: number;
  formattedRange: string;
  dueDate: string;
  nextDueDateAfter: string;
}

// Helper: compute the next N upcoming billing periods for advance payment
function getNextAdvancePeriods(
  m: Member,
  allFeeRecords: FeeRecord[],
  count: number = 1
): AdvancePeriod[] {
  if (!m || count <= 0) return [];

  const now = new Date();
  const [jYear, jMonth, jDay] = (m.join_date || '').split('-').map(Number);
  const joinDay = jDay || 1;
  const totalMonthlyFee = (Number(m.monthly_fee) || 0) + (Number(m.training_fees) || 0);

  // Find all fee records for this member
  const memberRecords = allFeeRecords.filter(fr => fr.member_id === m.id);
  const paidRecords = memberRecords.filter(fr => fr.paid || (Number(fr.amount_paid) >= Number(fr.amount) && Number(fr.amount) > 0));

  const tenure = Math.max(1, Number(m.tenure_months) || 1);
  const monthlyRate = Number(m.monthly_fee) || 0;
  const trainingFee = Number(m.training_fees) || 0;
  const totalFee = monthlyRate + trainingFee;
  const totalTenureFee = monthlyRate * tenure + trainingFee;
  const memberPaid = Number(m.amount_paid) || 0;
  const isTenurePaid = tenure > 1 && (memberPaid >= totalTenureFee || memberPaid >= totalFee) && totalFee > 0;

  let latestPaidPeriodStr: string | null = null;
  if (paidRecords.length > 0) {
    const sorted = [...paidRecords].sort((a, b) => (a.period_month || '').localeCompare(b.period_month || ''));
    latestPaidPeriodStr = sorted[sorted.length - 1]?.period_month || null;
  }
  if (isTenurePaid && jYear && jMonth) {
    const lastTenureDate = new Date(jYear, jMonth - 1 + tenure - 1, 1);
    const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
    if (!latestPaidPeriodStr || lastTenurePeriod > latestPaidPeriodStr) {
      latestPaidPeriodStr = lastTenurePeriod;
    }
  }

  let startYear: number;
  let startMonth: number; // 1-indexed

  if (latestPaidPeriodStr) {
    // Start from 1 month after the latest paid period
    const [lY, lM] = latestPaidPeriodStr.split('-').map(Number);
    const nextDate = new Date(lY || now.getFullYear(), (lM || (now.getMonth() + 1)), 1);
    startYear = nextDate.getFullYear();
    startMonth = nextDate.getMonth() + 1;
  } else if (memberRecords.length > 0) {
    // If there are unpaid records, start 1 month after the latest record
    const sorted = [...memberRecords].sort((a, b) => (a.period_month || '').localeCompare(b.period_month || ''));
    const latestRec = sorted[sorted.length - 1];
    const [lY, lM] = (latestRec.period_month || '').split('-').map(Number);
    const nextDate = new Date(lY || now.getFullYear(), (lM || (now.getMonth() + 1)), 1);
    startYear = nextDate.getFullYear();
    startMonth = nextDate.getMonth() + 1;
  } else if (m.join_date && jYear && jMonth) {
    startYear = jYear;
    startMonth = jMonth;
  } else {
    startYear = now.getFullYear();
    startMonth = now.getMonth() + 1;
  }

  const periods: AdvancePeriod[] = [];
  for (let i = 0; i < count; i++) {
    const cycleDate = new Date(startYear, startMonth - 1 + i, 1);
    const cYear = cycleDate.getFullYear();
    const cMonth = cycleDate.getMonth() + 1;
    const periodMonth = `${cYear}-${String(cMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(cYear, cMonth, 0).getDate();
    const periodEnd = `${cYear}-${String(cMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    const formattedRange = formatPeriodMonth(periodMonth, m.join_date);

    // Due date for this period
    const billingDay = Math.min(joinDay, lastDay);
    const dueDate = `${cYear}-${String(cMonth).padStart(2, '0')}-${String(billingDay).padStart(2, '0')}`;

    // Due date after paying this period (1 month later)
    const nextCycleDate = new Date(cYear, cMonth, 1);
    const nYear = nextCycleDate.getFullYear();
    const nMonth = nextCycleDate.getMonth() + 1;
    const nLastDay = new Date(nYear, nMonth, 0).getDate();
    const nBillingDay = Math.min(joinDay, nLastDay);
    const nextDueDateAfter = `${nYear}-${String(nMonth).padStart(2, '0')}-${String(nBillingDay).padStart(2, '0')}`;

    periods.push({
      period_month: periodMonth,
      period_end: periodEnd,
      amount: totalMonthlyFee,
      formattedRange,
      dueDate,
      nextDueDateAfter,
    });
  }

  return periods;
}

const PLAN_MONTH_OPTIONS = [1, 3, 6] as const;

function normalizePlanMonths(tenure: number | null | undefined): number {
  const months = Math.max(1, Number(tenure) || 1);
  if ((PLAN_MONTH_OPTIONS as readonly number[]).includes(months)) return months;
  if (months >= 6) return 6;
  if (months >= 3) return 3;
  return 1;
}

export type CycleAdjustment = {
  mode: 'none' | 'waived' | 'daily';
  days: number;
  rate: number;
};

// Package price matches member registration: gym fee × months, training added once.
function quotePaymentCycles(
  member: Member,
  unpaidFees: FeeRecord[],
  advancePeriods: AdvancePeriod[],
  includeTraining: boolean,
  trainingAmount: number,
  cycleAdjustments: Record<string, CycleAdjustment> = {}
) {
  const is155 = isMember155Match(member);
  const monthly = is155 ? 4000 : (Number(member.monthly_fee) || 0);
  const training = includeTraining ? Math.max(0, trainingAmount) : 0;
  let trainingLeft = training;

  const unpaidPriced = unpaidFees.map((fr) => {
    const amount = monthly + trainingLeft;
    trainingLeft = 0;
    const paid = Number(fr.amount_paid) || 0;
    const baseRemaining = Math.max(0, amount - paid);

    const adj = cycleAdjustments[fr.period_month] || cycleAdjustments[fr.id];
    let pricedRemaining = baseRemaining;
    let waiverDiscount = 0;

    if (adj?.mode === 'waived') {
      pricedRemaining = 0;
      waiverDiscount = baseRemaining;
    } else if (adj?.mode === 'daily') {
      const days = Math.max(0, Number(adj.days) || 0);
      const rate = Math.max(0, Number(adj.rate) || 300);
      const targetCharge = days * rate;
      pricedRemaining = Math.max(0, Math.min(baseRemaining, targetCharge - paid));
      waiverDiscount = Math.max(0, baseRemaining - pricedRemaining);
    }

    return {
      ...fr,
      pricedAmount: amount,
      pricedPaid: paid,
      pricedRemaining,
      waiverDiscount,
      adjustmentMode: adj?.mode || 'none',
      adjustmentDays: adj?.days,
      adjustmentRate: adj?.rate,
    };
  });

  const advancePriced = advancePeriods.map((adv) => {
    const amount = monthly + trainingLeft;
    trainingLeft = 0;
    return { ...adv, amount };
  });

  const total =
    unpaidPriced.reduce((sum, fr) => sum + fr.pricedRemaining, 0) +
    advancePriced.reduce((sum, adv) => sum + adv.amount, 0);

  return { monthly, training, unpaidPriced, advancePriced, total };
}

function getTodayLocalDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function MembersPage() {
  const queryClient = useQueryClient();
  const { data: userRole } = useRole();
  const { data: currentUser } = useCurrentUser();
  const isAdmin = userRole === 'admin';
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive' | 'unpaid' | 'pending'>('all');
  const [genderFilter, setGenderFilter] = useState<'all' | 'male' | 'female'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 20;

  // Fetch Profiles (for Added By staff names & Pending Approvals)
  const { data: profiles = [] } = useQuery({
    queryKey: ['profiles'],
    queryFn: async () => {
      let { data, error } = await supabase.from('profiles').select('*');
      if (error) {
        console.warn('Error fetching profiles with select(*), trying fallback:', error.message);
        const fb = await supabase
          .from('profiles')
          .select('id, full_name, email, role, section_access');
        if (!fb.error && fb.data) {
          data = fb.data as any;
          error = null;
        }
      }
      if (error) {
        console.error('Failed to fetch profiles:', error);
        return [];
      }
      return (data || []) as Profile[];
    },
  });

  // Fetch Pending Member Edits
  const { data: pendingEdits = [] } = useQuery({
    queryKey: ['member_pending_edits'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('member_pending_edits')
        .select('*')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      if (error) return [];
      return data as MemberPendingEdit[];
    },
  });

  // Map pending edits by member_id
  const pendingEditsByMemberId = useMemo(() => {
    const map: Record<string, MemberPendingEdit> = {};
    pendingEdits.forEach((pe) => {
      map[pe.member_id] = pe;
    });
    return map;
  }, [pendingEdits]);

  // Real-time listener for pending member edit requests
  useEffect(() => {
    const channel = supabase
      .channel('pending-edits-realtime')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'member_pending_edits',
        },
        (payload) => {
          queryClient.invalidateQueries({ queryKey: ['member_pending_edits'] });
          if (isAdmin) {
            const reqUserId = payload.new?.requested_by;
            const staffName = profiles.find((p) => p.id === reqUserId)?.full_name || 'Staff member';
            const isDelete = payload.new?.changes?.action === 'delete';
            if (isDelete) {
              toast.error(`🚨 Deletion request for member submitted by ${staffName}!`, {
                duration: 6000,
              });
            } else {
              toast.info(`🔔 New member edit request from ${staffName}!`, {
                duration: 6000,
              });
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isAdmin, profiles, queryClient]);
  
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  
  const [form, setForm] = useState({
    member_number: '',
    full_name: '',
    gender: 'male',
    phone: '',
    cnic: '',
    age: '',
    join_date: new Date().toISOString().slice(0, 10),
    tenure_months: 1,
    monthly_fee: '',
    training_fees: '0',
    admission_fee: '0',
    trainer_id: null as string | null,
    amount_paid: '',
    notes: '',
    photo_url: '' as string | null,
    active: true,
  });

  // Webcam states & refs
  const [isCameraActive, setIsCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [selectedMember, setSelectedMember] = useState<Member | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // Payment Modal State
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payModalMember, setPayModalMember] = useState<Member | null>(null);
  const [payModalIsAdvance, setPayModalIsAdvance] = useState(false);
  const [payModalAdvanceMonths, setPayModalAdvanceMonths] = useState(0);
  const [payDiscount, setPayDiscount] = useState('0');
  const [payAmountReceived, setPayAmountReceived] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [payDate, setPayDate] = useState(() => getTodayLocalDateString());
  const [payPlanMonths, setPayPlanMonths] = useState(1);
  const [payIncludeTraining, setPayIncludeTraining] = useState(false);
  const [payTrainingAmount, setPayTrainingAmount] = useState('0');
  const [payPlanTouched, setPayPlanTouched] = useState(false);
  const [cycleAdjustments, setCycleAdjustments] = useState<Record<string, CycleAdjustment>>({});

  // Fetch Attendance records for Pay Modal to verify attendance per cycle
  const { data: payModalAttendance = [], isLoading: loadingPayModalAttendance } = useQuery({
    queryKey: ['pay_modal_attendance', payModalMember?.id],
    queryFn: async () => {
      if (!payModalMember?.id) return [];
      const { data, error } = await supabase
        .from('attendance')
        .select('id, check_in, check_out')
        .eq('member_id', payModalMember.id)
        .order('check_in', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!payModalMember?.id && payModalOpen,
  });

  // Announcements State
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [announcementMessage, setAnnouncementMessage] = useState('');
  const [selectedAnnounceMemberIds, setSelectedAnnounceMemberIds] = useState<string[]>([]);
  const [announcementSearch, setAnnouncementSearch] = useState('');

  // Sender Phone & Saved Templates State
  const [senderPhone, setSenderPhone] = useState('03325158779');
  const [tempSenderPhone, setTempSenderPhone] = useState('03325158779');
  const [isEditingSender, setIsEditingSender] = useState(false);

  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [saveTemplateDialogOpen, setSaveTemplateDialogOpen] = useState(false);
  const [newTemplateTitle, setNewTemplateTitle] = useState('');

  // Bulk Broadcast Queue State
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkCurrentIndex, setBulkCurrentIndex] = useState(0);
  const [sentMemberIds, setSentMemberIds] = useState<string[]>([]);
  const [sendingBulk, setSendingBulk] = useState(false);


  // Fullsize Photo Lightbox State
  const [fullPhotoPreview, setFullPhotoPreview] = useState<{
    open: boolean;
    photoUrl: string | null;
    title?: string;
    subtitle?: string;
  }>({ open: false, photoUrl: null });

  const openFullPhoto = (photoUrl: string | null, title?: string, subtitle?: string) => {
    const resolved = normalizeImageSrc(photoUrl);
    if (!resolved) return;
    setFullPhotoPreview({
      open: true,
      photoUrl: resolved,
      title: title || 'Member Photo',
      subtitle,
    });
  };

  // Load persistent sender phone & templates on client mount
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const storedSender = localStorage.getItem('wa_sender_phone');
      if (storedSender) {
        setSenderPhone(storedSender);
        setTempSenderPhone(storedSender);
      }
      const storedTemplates = localStorage.getItem('wa_announcement_templates');
      if (storedTemplates) {
        try {
          setTemplates(JSON.parse(storedTemplates));
        } catch (e) {
          console.error('Failed to parse templates:', e);
        }
      } else {
        const defaultTemplates: MessageTemplate[] = [
          { id: '1', title: 'Welcome message', message: 'Welcome to Iron Lodge Gym! We are excited to have you on board with us.' },
          { id: '2', title: 'Fee Reminder', message: 'Dear Member, this is a friendly reminder that your monthly gym fee is due. Please clear it at your earliest convenience. Thank you! - Iron Lodge Gym' },
          { id: '3', title: 'Gym Notice', message: 'Attention Members: Please note our updated gym schedule and policies. Have a great workout! - Iron Lodge Gym' },
        ];
        setTemplates(defaultTemplates);
        localStorage.setItem('wa_announcement_templates', JSON.stringify(defaultTemplates));
      }
    }
  }, []);

  // Reset to page 1 whenever search or filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [search, filter, genderFilter]);

  // Delete Member State
  const [memberToDelete, setMemberToDelete] = useState<Member | null>(null);

  // Fetch Members
  const { data: members = [], isLoading } = useQuery({
    queryKey: ['members'],
    queryFn: async () => {
      const { data, error } = await supabase.from('members').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      
      // Auto-correct member 155 if monthly_fee was set to 6000 instead of 4000
      (data || []).forEach((m: any) => {
        if (isMember155Match(m)) {
          const mFee = Number(m.monthly_fee);
          const tenure = Number(m.tenure_months) || 1;
          if (mFee !== 4000 || tenure > 1) {
            console.log(`[AutoFix] Correcting Member 155 profile (monthly_fee: ${mFee} -> 4000, tenure: ${tenure} -> 1)`);
            m.monthly_fee = 4000;
            m.tenure_months = 1;
            supabase.from('members').update({ monthly_fee: 4000, tenure_months: 1 }).eq('id', m.id).then();
          }
        }
      });

      return data as Member[];
    },
  });

  // Fetch Trainers
  const { data: trainers = [] } = useQuery({
    queryKey: ['trainers'],
    queryFn: async () => {
      const { data, error } = await supabase.from('trainers').select('*').order('name', { ascending: true });
      if (error) return [];
      return data as Trainer[];
    },
  });

  // Fetch ALL fee records for all members (for current month status + pay modal)
  const { data: allFeeRecords = [] } = useQuery({
    queryKey: ['all_fee_records'],
    queryFn: async () => {
      // Must be complete: any month missing here is treated as unpaid below.
      const feeData = await fetchAllRows((from, to) => supabase.from('fee_records')
        .select('id, member_id, amount, amount_paid, discount, period_month, period_end, paid, paid_at, payment_method, collected_by')
        .order('period_month', { ascending: false })
        .order('id')
        .range(from, to));

      let memberData: any[] | undefined = queryClient.getQueryData<any[]>(['members']);
      if (!memberData || memberData.length === 0) {
        const { data } = await supabase.from('members')
          .select('id, member_number, join_date, tenure_months, monthly_fee, training_fees, amount_paid, active');
        memberData = data || [];
      }

      if (!memberData || memberData.length === 0) return (feeData || []) as FeeRecord[];

      const memberMap = new Map(memberData.map((m: any) => [m.id, m]));
      const staleRecordIds: string[] = [];
      const priorRecordIds: string[] = [];
      const tenureRecordIdsToMarkPaid: string[] = [];

      const reconciledFees: any[] = (feeData || []).filter((fr: any) => {
        const m = memberMap.get(fr.member_id);
        if (!m || !m.join_date) return true;

        const [jY, jM, jD] = m.join_date.split('-').map(Number);
        if (!jY || !jM) return true;
        const joinPeriodMonth = `${jY}-${String(jM).padStart(2, '0')}-01`;
        const joinDay = jD || 1;

        // Record strictly before join date is invalid. Never delete one that holds a payment.
        if (fr.period_month < joinPeriodMonth) {
          if (!fr.paid && Number(fr.amount_paid || 0) === 0) priorRecordIds.push(fr.id);
          return false;
        }

        // Check if record is after the member's registration tenure
        const tenure = Math.max(1, Number(m.tenure_months) || 1);
        const lastTenureDate = new Date(jY, jM - 1 + tenure - 1, 1);
        const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;

        // Check latest allowed due month based on current day vs member join day
        const now = new Date();
        const currentDay = now.getDate();
        const latestDueMonth = currentDay >= joinDay
          ? new Date(now.getFullYear(), now.getMonth(), 1)
          : new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const latestDueMonthKey = `${latestDueMonth.getFullYear()}-${String(latestDueMonth.getMonth() + 1).padStart(2, '0')}-01`;

        const monthlyRate = Number(m.monthly_fee) || 0;
        const trainingFee = Number(m.training_fees) || 0;
        const totalFee = monthlyRate + trainingFee;
        const totalTenureFee = monthlyRate * tenure + trainingFee;
        const memberPaid = Number(m.amount_paid) || 0;
        const isTenurePaid = totalFee > 0 && (memberPaid >= totalTenureFee || memberPaid >= totalFee);

        // Multi-month plans: future unpaid cycles beyond tenure & beyond current due month are omitted.
        if (
          tenure > 1 &&
          !fr.paid &&
          Number(fr.amount_paid || 0) === 0 &&
          fr.collected_by == null &&
          String(fr.period_month || '').slice(0, 10) > lastTenurePeriod &&
          String(fr.period_month || '').slice(0, 10) > latestDueMonthKey
        ) {
          priorRecordIds.push(fr.id);
          return false;
        }

        if (!fr.paid && Number(fr.amount_paid || 0) === 0 && fr.period_month > latestDueMonthKey) {
          priorRecordIds.push(fr.id);
          return false;
        }

        if (fr.period_month <= lastTenurePeriod) {
          // If within tenure and member paid their tenure fee, ensure marked as paid.
          // Records collected or corrected by a person (collected_by set) are left as saved.
          if (isTenurePaid && fr.collected_by == null && (!fr.paid || Number(fr.amount_paid || 0) < totalFee)) {
            tenureRecordIdsToMarkPaid.push(fr.id);
            fr.paid = true;
            fr.amount_paid = totalFee;
            fr.paid_at = fr.paid_at || (m.join_date ? `${m.join_date}T12:00:00.000Z` : now.toISOString());
          }
        } else if (tenure > 1 && fr.collected_by == null && String(fr.period_month || '').slice(0, 10) > latestDueMonthKey) {
          priorRecordIds.push(fr.id);
          return false;
        } else if (fr.collected_by == null && (fr.paid || Number(fr.amount_paid) > 0)) {
          // If after tenure and not collected manually via collect modal, it must be unpaid
          staleRecordIds.push(fr.id);
          fr.paid = false;
          fr.amount_paid = 0;
          fr.paid_at = null;
        }

        // Reconcile unpaid records:
        // Recurring dues after registration should match totalFee (monthly_fee + training_fees),
        // rather than carrying over one-time admission fees or outdated package amounts.
        const isMember155 = isMember155Match(m);
        if (isMember155 && !fr.paid && Number(fr.amount_paid || 0) === 0) {
          if (Number(fr.amount) !== 4000) {
            console.log(`[AutoFix] Correcting Member 155 unpaid record ${fr.id}: ${fr.amount} -> 4000`);
            fr.amount = 4000;
            supabase.from('fee_records').update({ amount: 4000 }).eq('id', fr.id).then();
          }
        } else if (fr.period_month > lastTenurePeriod && !fr.paid && Number(fr.amount_paid || 0) === 0) {
          const targetMonthlyRate = totalFee;
          if (targetMonthlyRate > 0 && Number(fr.amount) !== targetMonthlyRate) {
            console.log(`[AutoFix] Correcting unpaid fee record ${fr.id} for member #${m.member_number}: ${fr.amount} -> ${targetMonthlyRate}`);
            fr.amount = targetMonthlyRate;
            supabase.from('fee_records').update({ amount: targetMonthlyRate }).eq('id', fr.id).then();
          }
        }

        return true;
      });

      // Ensure every month within a paid tenure has a record in reconciledFees
      const missingTenureRecordsToInsert: any[] = [];
      const existingKeySet = new Set(reconciledFees.map((fr: any) => `${fr.member_id}_${fr.period_month}`));

      for (const m of memberData) {
        if (!m.join_date) continue;
        const [jY, jM, jD] = m.join_date.split('-').map(Number);
        if (!jY || !jM) continue;

        const tenure = Math.max(1, Number(m.tenure_months) || 1);
        const monthlyRate = Number(m.monthly_fee) || 0;
        const trainingFee = Number(m.training_fees) || 0;
        const totalFee = monthlyRate + trainingFee;
        const totalTenureFee = monthlyRate * tenure + trainingFee;
        const memberPaid = Number(m.amount_paid) || 0;
        const isTenurePaid = (memberPaid >= totalTenureFee || memberPaid >= totalFee) && totalFee > 0;

        if (!isTenurePaid) continue;

        const joinDay = jD || 1;
        const nowDate = new Date();
        const currentDay = nowDate.getDate();
        const latestDueMonth = currentDay >= joinDay
          ? new Date(nowDate.getFullYear(), nowDate.getMonth(), 1)
          : new Date(nowDate.getFullYear(), nowDate.getMonth() - 1, 1);

        const lastTenureDate = new Date(jY, jM - 1 + tenure - 1, 1);
        const maxCursorDate = latestDueMonth > lastTenureDate ? latestDueMonth : lastTenureDate;
        let cursor = new Date(jY, jM - 1, 1);

        while (cursor <= maxCursorDate) {
          const y = cursor.getFullYear();
          const mon = cursor.getMonth() + 1;
          const pMonth = `${y}-${String(mon).padStart(2, '0')}-01`;
          const key = `${m.id}_${pMonth}`;

          if (!existingKeySet.has(key)) {
            const lastDay = new Date(y, mon, 0).getDate();
            const pEnd = `${y}-${String(mon).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
            const isWithinTenure = cursor <= lastTenureDate;

            if (isWithinTenure) {
              const paidAtStr = m.join_date ? `${m.join_date}T12:00:00.000Z` : nowDate.toISOString();

              const newRec: FeeRecord = {
                id: `v_${m.id}_${pMonth}`,
                member_id: m.id,
                amount: totalFee,
                amount_paid: totalFee,
                discount: 0,
                period_month: pMonth,
                period_end: pEnd,
                paid: true,
                paid_at: paidAtStr,
                payment_method: 'cash',
                collected_by: null,
              };
              reconciledFees.push(newRec);
              existingKeySet.add(key);

              missingTenureRecordsToInsert.push({
                member_id: m.id,
                amount: totalFee,
                amount_paid: totalFee,
                discount: 0,
                period_month: pMonth,
                period_end: pEnd,
                paid: true,
                paid_at: paidAtStr,
                payment_method: 'cash',
              });
            } else if (m.active) {
              const newUnpaidRec: FeeRecord = {
                id: `due_${m.id}_${pMonth}`,
                member_id: m.id,
                amount: totalFee,
                amount_paid: 0,
                discount: 0,
                period_month: pMonth,
                period_end: pEnd,
                paid: false,
                paid_at: null,
                payment_method: null,
                collected_by: null,
              };
              reconciledFees.push(newUnpaidRec);
              existingKeySet.add(key);

              missingTenureRecordsToInsert.push({
                member_id: m.id,
                amount: totalFee,
                amount_paid: 0,
                discount: 0,
                period_month: pMonth,
                period_end: pEnd,
                paid: false,
                paid_at: null,
                payment_method: null,
              });
            }
          }
          cursor.setMonth(cursor.getMonth() + 1);
        }
      }

      // Background cleanup & sync of records in database
      if (staleRecordIds.length > 0) {
        supabase.from('fee_records').update({ paid: false, amount_paid: 0, paid_at: null }).in('id', staleRecordIds).then();
      }
      if (priorRecordIds.length > 0) {
        supabase.from('fee_records').delete().in('id', priorRecordIds).then();
      }
      if (tenureRecordIdsToMarkPaid.length > 0) {
        for (const tid of tenureRecordIdsToMarkPaid) {
          const rec = (feeData || []).find((f: any) => f.id === tid);
          const m = rec ? memberMap.get(rec.member_id) : null;
          const fee = m ? (Number(m.monthly_fee) || 0) + (Number(m.training_fees) || 0) : (rec?.amount || 0);
          supabase.from('fee_records').update({ paid: true, amount_paid: fee }).eq('id', tid).then();
        }
      }
      if (missingTenureRecordsToInsert.length > 0) {
        supabase.from('fee_records').upsert(missingTenureRecordsToInsert, { onConflict: 'member_id,period_month', ignoreDuplicates: true }).then();
      }

      return reconciledFees as FeeRecord[];
    },
  });

  // Map: memberId -> current month fee record
  const currentMonthKey = getCurrentMonthKey();
  const memberCurrentFee = useMemo(() => {
    const map: Record<string, FeeRecord | undefined> = {};
    allFeeRecords.forEach(fr => {
      if (fr.period_month === currentMonthKey) {
        map[fr.member_id] = fr;
      }
    });
    return map;
  }, [allFeeRecords, currentMonthKey]);

  // Map: memberId -> all unpaid fee records
  const memberUnpaidFees = useMemo(() => {
    const map: Record<string, FeeRecord[]> = {};
    const memberMap = new Map(members.map(m => [m.id, m]));

    const feesByMember = new Map<string, FeeRecord[]>();
    allFeeRecords.forEach((fr) => {
      const list = feesByMember.get(fr.member_id) || [];
      list.push(fr);
      feesByMember.set(fr.member_id, list);
    });

    allFeeRecords.forEach(fr => {
      if (!fr.paid) {
        const m = memberMap.get(fr.member_id);
        const dueMonthKey = m?.join_date ? latestDuePeriod(m.join_date) : currentMonthKey;
        if (shouldHideFromFeeHistory(fr.period_month, feesByMember.get(fr.member_id) || [], dueMonthKey)) return;
        if (m && m.join_date) {
          const [jY, jM] = m.join_date.split('-').map(Number);
          if (jY && jM) {
            const tenure = Math.max(1, Number(m.tenure_months) || 1);
            const lastTenureDate = new Date(jY, jM - 1 + tenure - 1, 1);
            const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
            const monthlyRate = Number(m.monthly_fee) || 0;
            const trainingFee = Number(m.training_fees) || 0;
            const totalFee = monthlyRate + trainingFee;
            const totalTenureFee = monthlyRate * tenure + trainingFee;
            const memberPaid = Number(m.amount_paid) || 0;
            const isTenurePaid = (memberPaid >= totalTenureFee || memberPaid >= totalFee) && totalFee > 0;
            if (fr.period_month <= lastTenurePeriod && isTenurePaid && fr.collected_by == null) {
              return;
            }
          }
        }
        if (!map[fr.member_id]) map[fr.member_id] = [];
        map[fr.member_id].push(fr);
      }
    });
    // Sort each member's unpaid records oldest first
    Object.values(map).forEach(arr => arr.sort((a, b) => a.period_month.localeCompare(b.period_month)));
    return map;
  }, [allFeeRecords, members]);

  // Map assigned active clients count per trainer
  const trainerClientCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    members.forEach((m) => {
      if (m.trainer_id && m.active) {
        counts[m.trainer_id] = (counts[m.trainer_id] || 0) + 1;
      }
    });
    return counts;
  }, [members]);

  // Fetch Member Fee Records (for detail dialog)
  const { data: memberFees = [], isLoading: loadingFees } = useQuery({
    queryKey: ['member_fees', selectedMember?.id],
    queryFn: async () => {
      if (!selectedMember) return [];
      const { data, error } = await supabase.from('fee_records')
        .select('*')
        .eq('member_id', selectedMember.id)
        .order('period_month', { ascending: false });
      if (error) throw error;

      if (!selectedMember.join_date) return (data || []) as FeeRecord[];
      const [jY, jM, jD] = selectedMember.join_date.split('-').map(Number);
      if (!jY || !jM) return (data || []) as FeeRecord[];
      const joinPeriodMonth = `${jY}-${String(jM).padStart(2, '0')}-01`;
      const joinDay = jD || 1;

      // Clean up invalid pre-join records in background
      const invalidRecords = (data || []).filter((fr: any) => fr.period_month < joinPeriodMonth);
      if (invalidRecords.length > 0) {
        const invalidIds = invalidRecords.map((fr: any) => fr.id);
        supabase.from('fee_records').delete().in('id', invalidIds).then();
      }

      // Check max allowed active cycle:
      const now = new Date();
      const currentDay = now.getDate();
      const latestDueMonth = currentDay >= joinDay
        ? new Date(now.getFullYear(), now.getMonth(), 1)
        : new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const latestDueMonthKey = `${latestDueMonth.getFullYear()}-${String(latestDueMonth.getMonth() + 1).padStart(2, '0')}-01`;

      const tenure = Math.max(1, Number(selectedMember.tenure_months) || 1);
      const lastTenureDate = new Date(jY, jM - 1 + tenure - 1, 1);
      const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
      const periodKey = (value: string) => normalizePeriod(value);
      const dueMonth = latestDuePeriod(selectedMember.join_date);
      const isExtraUnpaidCycle = (fr: any) => {
        const unpaid = !fr.paid && Number(fr.amount_paid || 0) === 0;
        if (!unpaid) return false;
        if (shouldOmitUnpaidCycle(fr.period_month, data || [], { tenure, dueMonth })) return true;
        const period = periodKey(fr.period_month);
        if (tenure > 1 && period > lastTenurePeriod && period > latestDueMonthKey) return true;
        return period > latestDueMonthKey;
      };

      const futureUnpaidRecords = (data || []).filter(isExtraUnpaidCycle);
      if (futureUnpaidRecords.length > 0) {
        const futureIds = futureUnpaidRecords.map((fr: any) => fr.id).filter((id: string) => id && !String(id).startsWith('v_'));
        if (futureIds.length > 0) {
          supabase.from('fee_records').delete().in('id', futureIds).then();
        }
      }

      const isMember155 = isMember155Match(selectedMember);
      const recurringRate = isMember155 ? 4000 : ((Number(selectedMember.monthly_fee) || 0) + (Number(selectedMember.training_fees) || 0));

      const validRecords = (data || []).filter((fr: any) =>
        periodKey(fr.period_month) >= joinPeriodMonth &&
        !isExtraUnpaidCycle(fr) &&
        !shouldHideFromFeeHistory(fr.period_month, data || [], dueMonth) &&
        (fr.paid || Number(fr.amount_paid || 0) > 0 || periodKey(fr.period_month) <= latestDueMonthKey)
      ).map((fr: any) => {
        const isUnpaid = !fr.paid && Number(fr.amount_paid || 0) === 0;
        if (isUnpaid) {
          if (isMember155 && Number(fr.amount) !== 4000) {
            console.log(`[AutoFix memberFees] Correcting Member 155 record ${fr.id}: ${fr.amount} -> 4000`);
            fr.amount = 4000;
            supabase.from('fee_records').update({ amount: 4000 }).eq('id', fr.id).then();
          } else if (periodKey(fr.period_month) > lastTenurePeriod && recurringRate > 0 && Number(fr.amount) !== recurringRate) {
            console.log(`[AutoFix memberFees] Correcting unpaid record ${fr.id}: ${fr.amount} -> ${recurringRate}`);
            fr.amount = recurringRate;
            supabase.from('fee_records').update({ amount: recurringRate }).eq('id', fr.id).then();
          }
        }
        return fr;
      });

      // Ensure any missing due periods up to latestDueMonthKey are present in validRecords
      const existingPeriodSet = new Set(validRecords.map((r: any) => normalizePeriod(r.period_month)));
      const missingDueRecordsToInsert: any[] = [];

      let curDate = new Date(jY, jM - 1, 1);
      while (curDate <= latestDueMonth) {
        const cY = curDate.getFullYear();
        const cM = curDate.getMonth() + 1;
        const pMonth = `${cY}-${String(cM).padStart(2, '0')}-01`;

        if (!existingPeriodSet.has(pMonth)) {
          const lastDay = new Date(cY, cM, 0).getDate();
          const pEnd = `${cY}-${String(cM).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
          const isWithinTenure = curDate <= lastTenureDate;

          const newRecord: FeeRecord = {
            id: `due_${selectedMember.id}_${pMonth}`,
            member_id: selectedMember.id,
            amount: recurringRate,
            amount_paid: isWithinTenure ? recurringRate : 0,
            discount: 0,
            period_month: pMonth,
            period_end: pEnd,
            paid: isWithinTenure,
            paid_at: isWithinTenure ? (selectedMember.join_date ? `${selectedMember.join_date}T12:00:00.000Z` : now.toISOString()) : null,
            payment_method: isWithinTenure ? 'cash' : null,
            collected_by: null,
            status: isWithinTenure ? 'paid' : 'unpaid',
          };

          validRecords.push(newRecord);
          existingPeriodSet.add(pMonth);

          if (!isWithinTenure) {
            missingDueRecordsToInsert.push({
              member_id: selectedMember.id,
              amount: recurringRate,
              amount_paid: 0,
              discount: 0,
              period_month: pMonth,
              period_end: pEnd,
              paid: false,
              paid_at: null,
              payment_method: null,
            });
          }
        }
        curDate.setMonth(curDate.getMonth() + 1);
      }

      if (missingDueRecordsToInsert.length > 0) {
        supabase.from('fee_records').upsert(missingDueRecordsToInsert, { onConflict: 'member_id,period_month', ignoreDuplicates: true }).then();
      }

      validRecords.sort((a: any, b: any) => (b.period_month || '').localeCompare(a.period_month || ''));
      return validRecords as FeeRecord[];
    },
    enabled: !!selectedMember,
  });

  // Auto-generate missing fee records when opening member detail
  const generateMemberFees = useMutation({
    mutationFn: async (memberId: string) => {
      const res = await fetch('/api/fees/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to generate fee records');
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['member_fees'] });
      queryClient.invalidateQueries({ queryKey: ['all_fee_records'] });
    },
  });

  // Fetch Member Attendance Records (for detail dialog attendance tab)
  const { data: memberAttendance = [], isLoading: loadingAttendance } = useQuery({
    queryKey: ['member_attendance', selectedMember?.id],
    queryFn: async () => {
      if (!selectedMember?.id) return [];
      const { data, error } = await supabase
        .from('attendance')
        .select('id, check_in, check_out, source, notes, guest_name, marked_by, profiles(full_name)')
        .eq('member_id', selectedMember.id)
        .order('check_in', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedMember?.id && detailOpen,
  });

  // When opening member detail, ensure fee records exist for all months
  useEffect(() => {
    if (selectedMember && detailOpen) {
      generateMemberFees.mutate(selectedMember.id);
    }
  }, [selectedMember?.id, detailOpen]);

  // Camera Management
  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setIsCameraActive(false);
  };

  const startCamera = async () => {
    try {
      stopCamera();
      const mediaStream = await navigator.mediaDevices.getUserMedia({ video: { width: 400, height: 400, facingMode: 'user' } });
      streamRef.current = mediaStream;
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
      setIsCameraActive(true);
    } catch (err) {
      toast.error('Unable to access camera. Please check permissions.');
    }
  };

  useEffect(() => {
    if (isCameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [isCameraActive]);

  useEffect(() => {
    if (!dialogOpen) {
      stopCamera();
    }
  }, [dialogOpen]);

  const capturePhoto = async () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 300;
    canvas.height = videoRef.current.videoHeight || 300;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      const rawDataUrl = canvas.toDataURL('image/jpeg', 0.85);
      const compressedDataUrl = await compressDataUrl(rawDataUrl, 400, 400, 0.72);
      setForm((prev) => ({ ...prev, photo_url: compressedDataUrl }));
      stopCamera();
      toast.success('Photo captured & compressed!');
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Please select a valid image file');
      return;
    }
    try {
      const compressed = await compressImageFile(file, 400, 400, 0.72);
      setForm((prev) => ({ ...prev, photo_url: compressed }));
      stopCamera();
      toast.success('Image compressed & selected from device');
    } catch (err: any) {
      console.error('Failed to compress image:', err);
      toast.error('Failed to process image');
    }
    e.target.value = '';
  };

  // Calculations for form summary
  const currentTenureMonths = Number(form.tenure_months) || 1;
  const currentEnteredFee = Number(form.monthly_fee) || 0;
  const currentMonthlyFee = currentTenureMonths > 0 ? (currentEnteredFee / currentTenureMonths) : currentEnteredFee;
  const currentTrainingFee = Number(form.training_fees) || 0;
  const currentAdmissionFee = Number(form.admission_fee) || 0;
  const totalPayable = currentEnteredFee + currentTrainingFee + currentAdmissionFee;
  const currentAmountPaid = form.amount_paid === '' ? totalPayable : (isNaN(Number(form.amount_paid)) ? 0 : Number(form.amount_paid));
  const remainingFees = Math.max(0, totalPayable - currentAmountPaid);

  const cleanFormMemberNum = (form.member_number || '').trim();
  const dupMemberNumber = cleanFormMemberNum ? members.find((m) => {
    if (editing && m.id === editing.id) return false;
    const mNumClean = (m.member_number || '').trim();
    if (!mNumClean) return false;
    const numA = parseInt(cleanFormMemberNum, 10);
    const numB = parseInt(mNumClean, 10);
    if (!isNaN(numA) && !isNaN(numB)) {
      return numA === numB;
    }
    return mNumClean.toLowerCase() === cleanFormMemberNum.toLowerCase();
  }) : null;

  const saveMutation = useMutation({
    mutationFn: async (data: typeof form) => {
      // Validate duplicate member number, phone or CNIC
      const cleanMemberNum = (data.member_number || '').trim();
      const cleanPhone = (data.phone || '').trim();
      const cleanCnic = (data.cnic || '').trim();
      const phoneDigits = cleanPhone.replace(/\D/g, '');
      const cnicDigits = cleanCnic.replace(/\D/g, '');

      if (!cleanMemberNum) {
        throw new Error('Member number is required.');
      }

      if (cleanMemberNum) {
        const dupMemberNum = members.find((m) => {
          if (editing && m.id === editing.id) return false;
          const mNumClean = (m.member_number || '').trim();
          if (!mNumClean) return false;
          const numA = parseInt(cleanMemberNum, 10);
          const numB = parseInt(mNumClean, 10);
          if (!isNaN(numA) && !isNaN(numB)) {
            return numA === numB;
          }
          return mNumClean.toLowerCase() === cleanMemberNum.toLowerCase();
        });
        if (dupMemberNum) {
          throw new Error(`Member number "${cleanMemberNum}" already exists for member "${dupMemberNum.full_name}". Please enter a unique member number.`);
        }
      }

      if (phoneDigits) {
        const dupPhone = members.find((m) => {
          if (editing && m.id === editing.id) return false;
          const mDigits = (m.phone || '').replace(/\D/g, '');
          return mDigits.length > 0 && mDigits === phoneDigits;
        });
        if (dupPhone) {
          throw new Error(`Phone number already exists for member "${dupPhone.full_name}". Please try with a new number.`);
        }
      }

      if (cnicDigits) {
        const dupCnic = members.find((m) => {
          if (editing && m.id === editing.id) return false;
          const mDigits = (m.cnic || '').replace(/\D/g, '');
          return mDigits.length > 0 && mDigits === cnicDigits;
        });
        if (dupCnic) {
          throw new Error(`CNIC already exists for member "${dupCnic.full_name}". Please try with a new CNIC.`);
        }
      }

      const tenureMonths = Number(data.tenure_months) || 1;
      const enteredFee = Number(data.monthly_fee) || 0;
      const calcMonthly = tenureMonths > 0 ? (enteredFee / tenureMonths) : enteredFee;
      const calcTraining = Number(data.training_fees) || 0;
      const calcAdmission = Number(data.admission_fee) || 0;
      const totalPayableForTenure = enteredFee + calcTraining;
      const totalInitialPayable = totalPayableForTenure + calcAdmission;
      const rawPaid = data.amount_paid === '' ? totalInitialPayable : Number(data.amount_paid);
      const paidAmount = isNaN(rawPaid) ? totalInitialPayable : rawPaid;

      // Store photos in Supabase Storage, not as base64 in the members row
      const photoUrl = await ensureMemberPhotoUrl(supabase, data.photo_url, editing?.id || data.member_number);

      const payload: Record<string, any> = {
        member_number: data.member_number,
        full_name: data.full_name,
        gender: data.gender || 'male',
        phone: data.phone || null,
        cnic: data.cnic || null,
        age: data.age ? Number(data.age) : null,
        join_date: data.join_date,
        tenure_months: tenureMonths,
        monthly_fee: Math.round(calcMonthly * 100) / 100,
        training_fees: calcTraining,
        admission_fee: calcAdmission,
        trainer_id: data.trainer_id || null,
        amount_paid: paidAmount,
        notes: data.notes || null,
        photo_url: photoUrl,
        active: data.active,
      };

      if (calcAdmission > 0) {
        payload.notes = embedAdmissionFeeInNotes(payload.notes, calcAdmission);
      }

      if (editing) {
        const existingStaffIds = getAssignedStaffIds(editing);
        if (existingStaffIds.length > 0) {
          payload.notes = embedStaffIdsInNotes(payload.notes, existingStaffIds);
        }
      }

      if (editing && !isAdmin) {
        // Staff member attempting to edit — submit to pending approvals instead of direct update
        const { error } = await supabase.from('member_pending_edits').insert({
          member_id: editing.id,
          requested_by: currentUser?.id,
          status: 'pending',
          changes: payload,
        });
        if (error) throw error;
        return { isPendingEdit: true };
      }

      if (!editing) {
        if (currentUser?.id) {
          payload.created_by = currentUser.id;
        }

        // Auto-assign staff based on gender auto-assignment rules if not manually specified
        if (!payload.assigned_staff_id && (!payload.assigned_staff_ids || payload.assigned_staff_ids.length === 0)) {
          let staffProfiles = profiles;
          if (!staffProfiles || staffProfiles.length === 0) {
            try {
              const { data: freshProfiles } = await supabase.from('profiles').select('*');
              if (freshProfiles && freshProfiles.length > 0) {
                staffProfiles = freshProfiles as any;
              }
            } catch { /* ignore */ }
          }

          if (staffProfiles && staffProfiles.length > 0) {
            const memberGender = (payload.gender || 'male').toLowerCase();
            const matchingStaffIds = staffProfiles
              .filter((p: any) => {
                // Check native columns first (support boolean or string 'true')
                if (memberGender === 'male' && (p.auto_assign_male === true || p.auto_assign_male === 'true')) return true;
                if (memberGender === 'female' && (p.auto_assign_female === true || p.auto_assign_female === 'true')) return true;
                // Fall back to section_access JSON
                if (typeof p.section_access === 'string') {
                  try {
                    let flags: any = null;
                    if (p.section_access.startsWith('auto_assign:')) {
                      flags = JSON.parse(p.section_access.replace('auto_assign:', ''));
                    } else if (p.section_access.startsWith('{')) {
                      flags = JSON.parse(p.section_access);
                    }
                    if (flags) {
                      if (memberGender === 'male' && (flags.auto_assign_male === true || flags.auto_assign_male === 'true')) return true;
                      if (memberGender === 'female' && (flags.auto_assign_female === true || flags.auto_assign_female === 'true')) return true;
                    }
                  } catch { /* ignore */ }
                }
                return false;
              })
              .map((p: any) => p.id);

            if (matchingStaffIds.length > 0) {
              payload.assigned_staff_ids = matchingStaffIds;
              payload.assigned_staff_id = matchingStaffIds[0];
              payload.notes = embedStaffIdsInNotes(payload.notes, matchingStaffIds);
            }
          }
        }
      }

      let currentPayload: Record<string, any> = { ...payload };
      let newMember: any = null;

      console.log('[saveMember] Starting save. editing:', editing?.id, 'payload:', currentPayload);

      for (let attempt = 0; attempt < 6; attempt++) {
        if (editing) {
          console.log(`[saveMember] Attempt ${attempt + 1} — update payload:`, JSON.stringify(currentPayload));
          const { data, error } = await supabase.from('members').update(currentPayload).eq('id', editing.id).select().single();
          if (!error) {
            console.log('[saveMember] Update success. Returned data:', data);
            newMember = data;
            break;
          }
          console.error('[saveMember] Update error:', error.message, error.details, error.hint);
          const missingCol = (
            error.message?.match(/Could not find the '([^']+)' column/i)?.[1] ||
            error.message?.match(/column\s+["']?([^"'\s\.]+)["']?\s+(?:of\s+relation\s+["']?[^"'\s]+["']?\s+)?does not exist/i)?.[1] ||
            error.message?.match(/column\s+[^"'\s\.]+\.["']?([^"'\s]+)["']?\s+does not exist/i)?.[1] ||
            error.details?.match(/column\s+["']?([^"'\s\.]+)["']?\s+(?:of\s+relation\s+["']?[^"'\s]+["']?\s+)?does not exist/i)?.[1] ||
            error.details?.match(/column\s+[^"'\s\.]+\.["']?([^"'\s]+)["']?\s+does not exist/i)?.[1]
          );
          if (missingCol && missingCol in currentPayload) {
            console.warn(`[saveMember] Stripping missing column: ${missingCol}`);
            delete currentPayload[missingCol];
            continue;
          }
          let removed = false;
          for (const col of ['admission_fee', 'assigned_staff_ids', 'assigned_staff_id', 'tenure_months', 'member_number', 'amount_paid', 'training_fees', 'trainer_id', 'gender', 'age', 'created_by']) {
            if (col in currentPayload && (error.message?.includes(col) || error.details?.includes(col))) {
              console.warn(`[saveMember] Fallback stripping column: ${col}`);
              delete currentPayload[col];
              removed = true;
            }
          }
          if (removed) continue;
          throw error;
        } else {
          const { data, error } = await supabase.from('members').insert(currentPayload).select().single();
          if (!error) {
            newMember = data;
            break;
          }
          const missingCol = (
            error.message?.match(/Could not find the '([^']+)' column/i)?.[1] ||
            error.message?.match(/column\s+["']?([^"'\s\.]+)["']?\s+(?:of\s+relation\s+["']?[^"'\s]+["']?\s+)?does not exist/i)?.[1] ||
            error.message?.match(/column\s+[^"'\s\.]+\.["']?([^"'\s]+)["']?\s+does not exist/i)?.[1] ||
            error.details?.match(/column\s+["']?([^"'\s\.]+)["']?\s+(?:of\s+relation\s+["']?[^"'\s]+["']?\s+)?does not exist/i)?.[1] ||
            error.details?.match(/column\s+[^"'\s\.]+\.["']?([^"'\s]+)["']?\s+does not exist/i)?.[1]
          );
          if (missingCol && missingCol in currentPayload) {
            delete currentPayload[missingCol];
            continue;
          }
          let removed = false;
          for (const col of ['admission_fee', 'assigned_staff_ids', 'assigned_staff_id', 'tenure_months', 'member_number', 'amount_paid', 'training_fees', 'trainer_id', 'gender', 'age', 'created_by']) {
            if (col in currentPayload && (error.message?.includes(col) || error.details?.includes(col))) {
              console.warn(`[saveMember] Fallback stripping column: ${col}`);
              delete currentPayload[col];
              removed = true;
            }
          }
          if (removed) continue;
          throw error;
        }
      }

      // For editing: sync fee records so changes to amount_paid (e.g. 4000→0) are reflected
      if (editing && newMember) {
        await syncMemberFeeRecords(
          newMember.id,
          payload.join_date || editing.join_date,
          tenureMonths,
          totalPayableForTenure,
          paidAmount,
          calcAdmission,
          currentUser?.id || null
        );
      }

      // Create initial fee records for new member across the tenure periods
      if (!editing && newMember) {
        await syncMemberFeeRecords(
          newMember.id,
          payload.join_date || new Date().toISOString().slice(0, 10),
          tenureMonths,
          totalPayableForTenure,
          paidAmount,
          calcAdmission,
          currentUser?.id || null
        );
      }

      return { isPendingEdit: false };
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: ['members'] });
      queryClient.invalidateQueries({ queryKey: ['all_fee_records'] });
      queryClient.invalidateQueries({ queryKey: ['member_pending_edits'] });
      queryClient.invalidateQueries({ queryKey: ['dash-fees'] });
      queryClient.invalidateQueries({ queryKey: ['dash-trend'] });
      queryClient.invalidateQueries({ queryKey: ['dash-active'] });
      queryClient.invalidateQueries({ queryKey: ['dash-recent-payment-records'] });
      if (result?.isPendingEdit) {
        toast.success('Member edit request submitted! Waiting for admin approval.');
      } else {
        toast.success(editing ? 'Member updated' : 'Member added');
      }
      stopCamera();
      setDialogOpen(false);
      setEditing(null);
    },
    onError: (e) => toast.error(e.message),
  });

  const approveEditMutation = useMutation({
    mutationFn: async (pendingEdit: MemberPendingEdit) => {
      const isDelete = pendingEdit.changes?.action === 'delete';

      if (isDelete) {
        // Mark approved, then delete member (which will cascade delete pending edit)
        await supabase
          .from('member_pending_edits')
          .update({
            status: 'approved',
            reviewed_by: currentUser?.id || null,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', pendingEdit.id);

        const { error: delError } = await supabase
          .from('members')
          .delete()
          .eq('id', pendingEdit.member_id);
        if (delError) throw delError;
      } else {
        // Apply changes with a retry loop that strips columns missing from the DB schema
        let applyPayload: Record<string, any> = { ...pendingEdit.changes };
        let updateError: any = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          const { error } = await supabase
            .from('members')
            .update(applyPayload)
            .eq('id', pendingEdit.member_id);
          if (!error) { updateError = null; break; }
          updateError = error;
          // Detect column that doesn't exist and strip it, then retry
          const missingCol = (
            error.message?.match(/Could not find the '([^']+)' column/i)?.[1] ||
            error.message?.match(/column [^\s\.]+\.([^\s]+) does not exist/i)?.[1] ||
            error.details?.match(/column [^\s\.]+\.([^\s]+) does not exist/i)?.[1]
          );
          if (missingCol && missingCol in applyPayload) {
            delete applyPayload[missingCol];
            continue;
          }
          // Fallback: strip known optional columns that might not exist
          let removed = false;
          for (const col of ['admission_fee', 'age', 'gender', 'cnic', 'member_number', 'training_fees', 'trainer_id', 'amount_paid', 'created_by']) {
            if (col in applyPayload && (error.message?.includes(col) || error.details?.includes(col))) {
              delete applyPayload[col];
              removed = true;
            }
          }
          if (removed) continue;
          break; // non-recoverable error
        }
        if (updateError) throw updateError;

        // Sync fee records so tenure/fee changes take effect (e.g. 1 month → 3 months)
        const changes = pendingEdit.changes || {};
        if (changes.join_date || changes.tenure_months || changes.amount_paid || changes.monthly_fee || changes.training_fees || changes.admission_fee !== undefined) {
          // Fetch the latest member data after the update so we have accurate values
          const { data: updatedMember } = await supabase
            .from('members')
            .select('join_date, tenure_months, monthly_fee, training_fees, admission_fee, amount_paid, notes')
            .eq('id', pendingEdit.member_id)
            .single();
          if (updatedMember) {
            const syncTenure = Number(updatedMember.tenure_months) || 1;
            const syncMonthly = Number(updatedMember.monthly_fee) || 0;
            const syncTraining = Number(updatedMember.training_fees) || 0;
            const syncAdmission = getMemberAdmissionFee(updatedMember);
            const syncTotal = syncMonthly * syncTenure + syncTraining;
            const syncPaid = updatedMember.amount_paid !== undefined && updatedMember.amount_paid !== null ? Number(updatedMember.amount_paid) : (syncTotal + syncAdmission);
            await syncMemberFeeRecords(
              pendingEdit.member_id,
              updatedMember.join_date,
              syncTenure,
              syncTotal,
              syncPaid,
              syncAdmission
            );
          }
        }

        const { error: editError } = await supabase
          .from('member_pending_edits')
          .update({
            status: 'approved',
            reviewed_by: currentUser?.id || null,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', pendingEdit.id);
        if (editError) throw editError;
      }
      return { isDelete };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['members'] });
      queryClient.invalidateQueries({ queryKey: ['member_pending_edits'] });
      queryClient.invalidateQueries({ queryKey: ['all_fee_records'] });
      queryClient.invalidateQueries({ queryKey: ['dash-fees'] });
      queryClient.invalidateQueries({ queryKey: ['dash-trend'] });
      queryClient.invalidateQueries({ queryKey: ['dash-active'] });
      queryClient.invalidateQueries({ queryKey: ['dash-recent-payment-records'] });
      if (result?.isDelete) {
        toast.success('Member deleted successfully upon approval!');
      } else {
        toast.success('Member details updated successfully!');
      }
    },
    onError: (err: any) => {
      toast.error(`Approval failed: ${err.message}`);
    },
  });

  const rejectEditMutation = useMutation({
    mutationFn: async (pendingEdit: MemberPendingEdit) => {
      const { error } = await supabase
        .from('member_pending_edits')
        .update({
          status: 'rejected',
          reviewed_by: currentUser?.id || null,
          reviewed_at: new Date().toISOString(),
        })
        .eq('id', pendingEdit.id);
      if (error) throw error;
      return { isDelete: pendingEdit.changes?.action === 'delete' };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['member_pending_edits'] });
      if (result?.isDelete) {
        toast.info('Member deletion request rejected.');
      } else {
        toast.info('Pending edit request rejected.');
      }
    },
    onError: (err: any) => {
      toast.error(`Rejection failed: ${err.message}`);
    },
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from('members').update({ active }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['members'] });
      toast.success('Member status updated');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!isAdmin) {
        // Staff member attempting to delete — submit to pending approvals instead of direct deletion
        const existingPending = pendingEdits.find(
          (pe) => pe.member_id === id && pe.status === 'pending'
        );
        if (existingPending) {
          throw new Error(
            existingPending.changes?.action === 'delete'
              ? 'A deletion request for this member is already pending admin approval.'
              : 'An edit request for this member is currently pending admin approval.'
          );
        }

        const { error } = await supabase.from('member_pending_edits').insert({
          member_id: id,
          requested_by: currentUser?.id,
          status: 'pending',
          changes: { action: 'delete' },
        });
        if (error) throw error;
        return { isPendingDelete: true };
      }

      // Admin direct deletion
      const { error } = await supabase.from('members').delete().eq('id', id);
      if (error) throw error;
      return { isPendingDelete: false };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['members'] });
      queryClient.invalidateQueries({ queryKey: ['member_pending_edits'] });
      if (result?.isPendingDelete) {
        toast.success('Deletion request submitted! Waiting for admin approval.');
      } else {
        toast.success('Member deleted successfully');
      }
      setMemberToDelete(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Bulk payment mutation
  const bulkPayMutation = useMutation({
    mutationFn: async ({
      feeIds,
      advanceRecords,
      amountPaid,
      discount,
      paymentMethod,
      paidAt,
      membership,
      feeAmountOverrides,
      cycleAdjustments,
    }: {
      feeIds: string[];
      advanceRecords?: Array<{
        member_id: string;
        period_month: string;
        period_end: string;
        amount: number;
      }>;
      amountPaid: number;
      discount: number;
      paymentMethod: string;
      paidAt?: string;
      membership?: {
        memberId: string;
        tenureMonths: number;
        trainingFees: number;
      };
      feeAmountOverrides?: Array<{ id: string; amount: number }>;
      cycleAdjustments?: Record<string, CycleAdjustment>;
    }) => {
      const res = await fetch('/api/fees/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feeIds,
          advanceRecords,
          amountPaid,
          discount,
          paymentMethod,
          paidAt,
          membership,
          feeAmountOverrides,
          cycleAdjustments,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to process payment');
      }
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['all_fee_records'] });
      queryClient.invalidateQueries({ queryKey: ['member_fees'] });
      queryClient.invalidateQueries({ queryKey: ['members'] });
      queryClient.invalidateQueries({ queryKey: ['dash-fees'] });
      toast.success(`Payment processed! ${data.summary?.remaining > 0 ? `Remaining: ${formatCurrency(data.summary.remaining)}` : 'Fully paid!'}`);
      setPayModalOpen(false);
      setPayModalMember(null);
      setPayModalIsAdvance(false);
      setPayModalAdvanceMonths(0);
      setPayPlanMonths(1);
      setPayIncludeTraining(false);
      setPayTrainingAmount('0');
      setPayPlanTouched(false);
      setCycleAdjustments({});
    },
    onError: (e) => toast.error(e.message),
  });

  function openAnnouncements() {
    setAnnouncementMessage('');
    setAnnouncementSearch('');
    setBulkMode(false);
    setBulkCurrentIndex(0);
    setSentMemberIds([]);
    // Default to selecting all active members
    setSelectedAnnounceMemberIds(members.filter((m) => m.active).map((m) => m.id));
    setAnnouncementOpen(true);
  }

  const formatPhoneForWA = (phone: string | null) => {
    if (!phone) return null;
    let cleaned = phone.replace(/\D/g, '');
    if (cleaned.startsWith('0')) {
      cleaned = '92' + cleaned.slice(1);
    } else if (!cleaned.startsWith('92') && cleaned.length === 10) {
      cleaned = '92' + cleaned;
    }
    return cleaned;
  };

  const handleSaveSenderPhone = () => {
    const cleanPhone = tempSenderPhone.trim();
    if (!cleanPhone) {
      toast.error('Please enter a valid phone number');
      return;
    }
    setSenderPhone(cleanPhone);
    if (typeof window !== 'undefined') {
      localStorage.setItem('wa_sender_phone', cleanPhone);
    }
    setIsEditingSender(false);
    toast.success(`Sender number updated to ${cleanPhone}`);
  };

  const handleSaveTemplate = () => {
    if (!newTemplateTitle.trim()) {
      toast.error('Please enter a template title');
      return;
    }
    if (!announcementMessage.trim()) {
      toast.error('Please enter a message before saving');
      return;
    }
    const newTpl: MessageTemplate = {
      id: Date.now().toString(),
      title: newTemplateTitle.trim(),
      message: announcementMessage.trim(),
    };
    const updated = [newTpl, ...templates];
    setTemplates(updated);
    if (typeof window !== 'undefined') {
      localStorage.setItem('wa_announcement_templates', JSON.stringify(updated));
    }
    toast.success(`Template "${newTpl.title}" saved successfully!`);
    setNewTemplateTitle('');
    setSaveTemplateDialogOpen(false);
  };

  const handleDeleteTemplate = (id: string, title: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = templates.filter((t) => t.id !== id);
    setTemplates(updated);
    if (typeof window !== 'undefined') {
      localStorage.setItem('wa_announcement_templates', JSON.stringify(updated));
    }
    toast.success(`Template "${title}" removed`);
  };

  const validSelectedMembers = useMemo(() => {
    return members.filter((m) => selectedAnnounceMemberIds.includes(m.id) && !!formatPhoneForWA(m.phone));
  }, [members, selectedAnnounceMemberIds]);

  const handleSendWhatsApp = async () => {
    if (!announcementMessage.trim()) {
      toast.error('Please enter an announcement message');
      return;
    }
    if (selectedAnnounceMemberIds.length === 0) {
      toast.error('Please select at least one member');
      return;
    }
    if (validSelectedMembers.length === 0) {
      toast.error('None of the selected members have valid phone numbers');
      return;
    }

    setSendingBulk(true);
    try {
      const recipients = validSelectedMembers.map((m) => ({
        phone: m.phone!,
        name: m.full_name,
      }));

      const res = await fetch('/api/announcements/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: announcementMessage,
          recipients,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to dispatch WhatsApp announcement');
      }

      setSentMemberIds(validSelectedMembers.map((m) => m.id));
      toast.success(
        `Dispatched bulk WhatsApp announcement to ${data.details?.totalSent || recipients.length} members!`
      );
      setAnnouncementOpen(false);
    } catch (err: any) {
      toast.error(err.message || 'Error dispatching WhatsApp announcement');
    } finally {
      setSendingBulk(false);
    }
  };


  const handleBulkSendNext = () => {
    if (bulkCurrentIndex >= validSelectedMembers.length) return;
    const currentMember = validSelectedMembers[bulkCurrentIndex];
    const phone = formatPhoneForWA(currentMember.phone);
    const encodedMsg = encodeURIComponent(announcementMessage);

    window.open(`https://wa.me/${phone}?text=${encodedMsg}`, '_blank');
    setSentMemberIds((prev) => Array.from(new Set([...prev, currentMember.id])));
    toast.success(`Sent to ${currentMember.full_name} (${bulkCurrentIndex + 1}/${validSelectedMembers.length})`);

    if (bulkCurrentIndex + 1 < validSelectedMembers.length) {
      setBulkCurrentIndex(bulkCurrentIndex + 1);
    } else {
      toast.success('All bulk WhatsApp messages completed!');
    }
  };

  const generateFeesMutation = useMutation({
    mutationFn: async () => {
      const now = new Date();
      const res = await fetch('/api/fees/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: now.getMonth() + 1, year: now.getFullYear() }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to generate fees');
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['all_fee_records'] });
      queryClient.invalidateQueries({ queryKey: ['member_fees'] });
      toast.success('Fees generated successfully');
    },
    onError: (e) => toast.error(e.message),
  });

  function openAdd() {
    setEditing(null);
    stopCamera();

    // Auto-generate member number (1, 2, etc.)
    let maxNum = 0;
    members.forEach((m) => {
      if (m.member_number) {
        const num = parseInt(m.member_number, 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      }
    });
    const nextNum = maxNum > 0 ? maxNum + 1 : members.length + 1;
    const generatedNum = String(nextNum);

    setForm({
      member_number: generatedNum,
      full_name: '',
      gender: 'male',
      phone: '',
      cnic: '',
      age: '',
      join_date: new Date().toISOString().slice(0, 10),
      tenure_months: 1,
      monthly_fee: '',
      training_fees: '',
      admission_fee: '',
      trainer_id: null,
      amount_paid: '',
      notes: '',
      photo_url: null,
      active: true,
    });
    setDialogOpen(true);
  }

  function openEdit(m: Member) {
    setEditing(m);
    stopCamera();
    const tenure = m.tenure_months || 1;
    const totalFee = (m.monthly_fee || 0) * tenure;
    const admFee = getMemberAdmissionFee(m);
    setForm({
      member_number: m.member_number || '',
      full_name: m.full_name,
      gender: m.gender || 'male',
      phone: m.phone || '',
      cnic: m.cnic || '',
      age: m.age != null ? String(m.age) : '',
      join_date: m.join_date,
      tenure_months: tenure,
      monthly_fee: String(totalFee),
      training_fees: String(m.training_fees || 0),
      admission_fee: String(admFee),
      trainer_id: m.trainer_id || null,
      amount_paid: String(m.amount_paid ?? (totalFee + (m.training_fees || 0) + admFee)),
      notes: cleanNotes(m.notes),
      photo_url: m.photo_url || null,
      active: m.active,
    });
    setDialogOpen(true);
  }

  function resetPayPlan(m: Member) {
    const plan = normalizePlanMonths(m.tenure_months);
    const hasTraining = (Number(m.training_fees) || 0) > 0;
    setPayPlanMonths(plan);
    setPayIncludeTraining(hasTraining);
    setPayTrainingAmount(String(Number(m.training_fees) || 0));
    setPayPlanTouched(false);
    return { plan, hasTraining, trainingAmount: String(Number(m.training_fees) || 0) };
  }

  // Open Payment Modal
  function openPayModal(m: Member) {
    setPayModalMember(m);
    setPayModalIsAdvance(false);
    setCycleAdjustments({});
    const { plan, hasTraining, trainingAmount } = resetPayPlan(m);

    // Compute the correct advance months for the member's plan so the
    // initial display matches the selected tab (e.g. 3333×3 for a 3-month plan).
    const unpaidCount = (memberUnpaidFees[m.id] || []).length;
    const advance = Math.max(0, plan - unpaidCount);
    setPayModalAdvanceMonths(advance);

    setPayDiscount('0');
    setPayMethod('cash');
    setPayDate(getTodayLocalDateString());

    if (plan > 1) {
      // Pre-fill the received amount and mark plan as touched so the
      // breakdown shows gym fee × months correctly on first render.
      setPayPlanTouched(true);
      const unpaid = memberUnpaidFees[m.id] || [];
      const advances = getNextAdvancePeriods(m, allFeeRecords, advance);
      const quote = quotePaymentCycles(m, unpaid, advances, hasTraining, Math.max(0, Number(trainingAmount) || 0));
      setPayAmountReceived(quote.total > 0 ? String(quote.total) : '');
    } else {
      setPayAmountReceived('');
    }

    setPayModalOpen(true);
  }

  // Open Advance Payment Modal
  function openAdvancePayModal(m: Member) {
    resetPayPlan(m);
    setPayModalMember(m);
    setPayModalIsAdvance(true);
    setCycleAdjustments({});
    setPayModalAdvanceMonths(1);
    setPayDiscount('0');
    setPayAmountReceived('');
    setPayMethod('cash');
    setPayDate(getTodayLocalDateString());
    setPayModalOpen(true);
  }

  // Payment modal calculations
  const payModalUnpaidFees = payModalMember ? (memberUnpaidFees[payModalMember.id] || []) : [];

  // Advance records computed for the modal if payModalAdvanceMonths > 0
  const payModalAdvancePeriods = useMemo(() => {
    if (!payModalMember || payModalAdvanceMonths <= 0) return [];
    const unpaid = memberUnpaidFees[payModalMember.id] || [];
    const unpaidPeriodSet = new Set(unpaid.map(fr => normalizePeriod(fr.period_month)));
    // Request extra periods to compensate for any that overlap with existing unpaid fees
    const raw = getNextAdvancePeriods(payModalMember, allFeeRecords, payModalAdvanceMonths + unpaidPeriodSet.size);
    const filtered = raw.filter(adv => !unpaidPeriodSet.has(normalizePeriod(adv.period_month)));
    return filtered.slice(0, payModalAdvanceMonths);
  }, [payModalMember, payModalAdvanceMonths, allFeeRecords, memberUnpaidFees]);

  const payTrainingAmountNum = Math.max(0, Number(payTrainingAmount) || 0);

  const payQuote = useMemo(() => {
    if (!payModalMember) return null;
    return quotePaymentCycles(
      payModalMember,
      payModalUnpaidFees,
      payModalAdvancePeriods,
      payIncludeTraining,
      payTrainingAmountNum,
      cycleAdjustments
    );
  }, [payModalMember, payModalUnpaidFees, payModalAdvancePeriods, payIncludeTraining, payTrainingAmountNum, cycleAdjustments]);

  const payModalOriginalDue = useMemo(() => {
    if (!payModalMember) return 0;
    const is155 = isMember155Match(payModalMember);
    const recurringRate = is155 ? 4000 : ((Number(payModalMember.monthly_fee) || 0) + (Number(payModalMember.training_fees) || 0));

    const unpaidSum = payModalUnpaidFees.reduce((sum, fr) => {
      let amt = Number(fr.amount) || 0;
      if (!fr.paid && Number(fr.amount_paid || 0) === 0 && recurringRate > 0) {
        if (is155) {
          amt = 4000;
        } else if (amt > recurringRate) {
          amt = recurringRate;
        }
      }
      const paid = Number(fr.amount_paid) || 0;
      const baseRemaining = Math.max(0, amt - paid);

      const adj = cycleAdjustments[fr.period_month] || cycleAdjustments[fr.id];
      if (adj?.mode === 'waived') {
        return sum;
      }
      if (adj?.mode === 'daily') {
        const days = Math.max(0, Number(adj.days) || 0);
        const rate = Math.max(0, Number(adj.rate) || 300);
        const targetCharge = days * rate;
        const adjustedDue = Math.max(0, Math.min(baseRemaining, targetCharge - paid));
        return sum + adjustedDue;
      }
      return sum + baseRemaining;
    }, 0);
    const advanceSum = payModalAdvancePeriods.reduce((sum, p) => sum + p.amount, 0);
    return unpaidSum + advanceSum;
  }, [payModalMember, payModalUnpaidFees, payModalAdvancePeriods, cycleAdjustments]);

  const payModalTotalDue = payPlanTouched ? (payQuote?.total || 0) : payModalOriginalDue;
  const payModalCycleCount = (payQuote?.unpaidPriced.length || 0) + (payQuote?.advancePriced.length || 0);

  const payModalDiscountNum = Math.max(0, Number(payDiscount) || 0);
  const payModalReceivedNum = Number(payAmountReceived) || 0;
  const payModalNetRemaining = Math.max(0, payModalTotalDue - payModalDiscountNum - payModalReceivedNum);
  const payModalTotalItemsCount = payModalUnpaidFees.length + payModalAdvancePeriods.length;

  const computedNextDueDateAfterPayment = useMemo(() => {
    if (!payModalMember) return null;
    if (payModalAdvancePeriods.length > 0) {
      const lastAdv = payModalAdvancePeriods[payModalAdvancePeriods.length - 1];
      return formatDate(lastAdv.nextDueDateAfter);
    }
    return getMemberNextDueDate(payModalMember, allFeeRecords);
  }, [payModalMember, payModalAdvancePeriods, allFeeRecords]);

  function advanceMonthsForPlan(member: Member, planMonths: number, isAdvance: boolean) {
    const unpaidCount = (memberUnpaidFees[member.id] || []).length;
    return Math.max(isAdvance ? 1 : 0, planMonths - unpaidCount);
  }

  function fillReceivedFor(
    member: Member,
    planMonths: number,
    includeTraining: boolean,
    trainingStr: string,
    advanceMonths: number,
    currentAdjustments = cycleAdjustments
  ) {
    const unpaid = memberUnpaidFees[member.id] || [];
    const advances = getNextAdvancePeriods(member, allFeeRecords, advanceMonths);
    const quote = quotePaymentCycles(member, unpaid, advances, includeTraining, Math.max(0, Number(trainingStr) || 0), currentAdjustments);
    setPayAmountReceived(quote.total > 0 ? String(quote.total) : '');
  }

  function applyPayPlan(planMonths: number) {
    if (!payModalMember) return;
    const advance = Math.min(12, advanceMonthsForPlan(payModalMember, planMonths, payModalIsAdvance));
    setPayPlanTouched(true);
    setPayPlanMonths(planMonths);
    setPayModalAdvanceMonths(advance);
    fillReceivedFor(payModalMember, planMonths, payIncludeTraining, payTrainingAmount, advance, cycleAdjustments);
  }

  function applyTrainingChoice(include: boolean, trainingStr: string = payTrainingAmount) {
    if (!payModalMember) return;
    setPayPlanTouched(true);
    setPayIncludeTraining(include);
    setPayTrainingAmount(trainingStr);
    fillReceivedFor(payModalMember, payPlanMonths, include, trainingStr, payModalAdvanceMonths, cycleAdjustments);
  }

  function applyAdvanceMonths(next: number) {
    if (!payModalMember) return;
    const advance = Math.max(payModalIsAdvance ? 1 : 0, Math.min(12, next));
    setPayModalAdvanceMonths(advance);
    const unpaidCount = (memberUnpaidFees[payModalMember.id] || []).length;
    const covered = unpaidCount + advance;
    if ((PLAN_MONTH_OPTIONS as readonly number[]).includes(covered)) {
      setPayPlanMonths(covered);
    }
    fillReceivedFor(payModalMember, payPlanMonths, payIncludeTraining, payTrainingAmount, advance, cycleAdjustments);
  }

  function handlePaySubmit() {
    if (!payModalMember || payModalTotalItemsCount === 0 || !payQuote) return;
    const hasWaiverOrAdj = Object.values(cycleAdjustments).some(
      (adj) => adj && (adj.mode === 'waived' || adj.mode === 'daily')
    );
    if (payModalReceivedNum <= 0 && payModalDiscountNum <= 0 && !hasWaiverOrAdj) {
      toast.error('Please enter amount received, discount, or apply an attendance discount');
      return;
    }
    if (payPlanTouched && payIncludeTraining && payTrainingAmountNum <= 0) {
      toast.error('Enter a training fee, or discontinue training');
      return;
    }
    const todayStr = getTodayLocalDateString();
    let computedPaidAt: string;
    if (!payDate || payDate === todayStr) {
      computedPaidAt = new Date().toISOString();
    } else {
      const now = new Date();
      const [y, m, d] = payDate.split('-').map(Number);
      const combined = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
      computedPaidAt = !isNaN(combined.getTime()) ? combined.toISOString() : new Date().toISOString();
    }

    bulkPayMutation.mutate({
      feeIds: payModalUnpaidFees.map(f => f.id),
      advanceRecords: (payPlanTouched ? payQuote.advancePriced : payModalAdvancePeriods).map(p => ({
        member_id: payModalMember.id,
        period_month: p.period_month,
        period_end: p.period_end,
        amount: p.amount,
      })),
      amountPaid: payModalReceivedNum,
      discount: payModalDiscountNum,
      paymentMethod: payMethod,
      paidAt: computedPaidAt,
      cycleAdjustments: isAdmin ? cycleAdjustments : undefined,
      ...(payPlanTouched
        ? {
            membership: {
              memberId: payModalMember.id,
              tenureMonths: payPlanMonths,
              trainingFees: payIncludeTraining ? payTrainingAmountNum : 0,
            },
            feeAmountOverrides: payQuote.unpaidPriced
              .filter(f => !String(f.id).startsWith('v_'))
              .map(f => ({ id: f.id, amount: f.pricedAmount })),
          }
        : {}),
    });
  }

  // Staff users only see members assigned to them; admins see all
  const staffFilteredMembers = useMemo(() => {
    if (isAdmin || !currentUser?.id) return members;
    return members.filter((m) => isMemberAssignedToStaff(m, currentUser.id));
  }, [members, isAdmin, currentUser?.id]);

  // Helper to get payment status info for a member
  // Uses the member's join_date to determine their billing day (e.g. joined Aug 10 → due on 10th each month)
  function getMemberPaymentStatus(m: Member) {
    const now = new Date();
    const today = now.getDate();
    const todayStr = getTodayLocalDateString();

    // Determine the member's billing day and join year/month safely from join_date
    const [jYear, jMonth, jDay] = (m.join_date || '').split('-').map(Number);
    const joinDay = jDay || 1;

    // Check if membership has already expired based on next due date
    const nextDueDateRaw = getMemberNextDueDateRaw(m, allFeeRecords);
    const isExpired = Boolean(nextDueDateRaw && nextDueDateRaw <= todayStr);

    // Check if this month's fee is actually due yet based on the member's billing day.
    // If the membership has already expired / passed its due date, it IS due immediately.
    const feeNotDueYet = !isExpired && today < joinDay;

    let currentFee = memberCurrentFee[m.id];
    let unpaidFees = memberUnpaidFees[m.id] || [];

    if (feeNotDueYet) {
      // If current month fee is already paid in advance, use it!
      // Otherwise, fee for current month is not due yet — use previous month's record as "current"
      if (!memberCurrentFee[m.id]?.paid) {
        const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const prevMonthKey = `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, '0')}-01`;
        currentFee = allFeeRecords.find(fr => fr.member_id === m.id && fr.period_month === prevMonthKey);

        // Exclude current month's fee record from unpaid list since it's not due yet
        unpaidFees = unpaidFees.filter(fr => fr.period_month !== currentMonthKey);
      }
    }

    // Check if member's initial registration tenure has already expired
    // E.g. joined July 10 (1 month tenure), today is August 20 (> 30 days) -> tenure expired.
    const tenureMonths = Math.max(1, Number(m.tenure_months) || 1);
    const targetPeriodMonth = feeNotDueYet && !memberCurrentFee[m.id]?.paid
      ? (() => {
          const pm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
          return `${pm.getFullYear()}-${String(pm.getMonth() + 1).padStart(2, '0')}-01`;
        })()
      : currentMonthKey;

    const lastTenureDate = new Date(jYear || now.getFullYear(), (jMonth || (now.getMonth() + 1)) - 1 + tenureMonths - 1, 1);
    const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;
    const isPastTenure = isExpired || targetPeriodMonth > lastTenurePeriod;

    const isMember155 = isMember155Match(m);
    const monthlyRate = isMember155 ? 4000 : (Number(m.monthly_fee) || 0);
    const trainingFee = Number(m.training_fees) || 0;
    const totalFee = isMember155 ? 4000 : (monthlyRate + trainingFee);
    const totalTenureFee = isMember155 ? 4000 : (monthlyRate * tenureMonths + trainingFee);
    const memberPaid = Number(m.amount_paid) || 0;
    const isTenurePaid = !isPastTenure && (memberPaid >= totalTenureFee || memberPaid >= totalFee) && totalFee > 0;

    // Exclude any unpaid records that are covered by the tenure package
    if (isTenurePaid) {
      unpaidFees = unpaidFees.filter(fr => fr.period_month > lastTenurePeriod);
    }

    const unpaidMonths = unpaidFees.length;

    // If within tenure and member paid the tenure package, they are 100% PAID!
    if (isTenurePaid) {
      return {
        status: 'paid' as const,
        percentage: 100,
        label: feeNotDueYet && !memberCurrentFee[m.id]?.paid ? 'Not Due Yet' : '100% Paid',
        unpaidMonths,
        totalDue: unpaidFees.reduce((s, f) => s + Math.max(0, (Number(f.amount) || 0) - (Number(f.amount_paid) || 0)), 0),
      };
    }

    // If target period is past tenure and has no separate manual fee collection, it is unpaid
    const isSeparatelyCollected = currentFee && (currentFee.collected_by != null || currentFee.payment_method === 'manual');
    const isCurrentPaid = currentFee && (isPastTenure ? (isSeparatelyCollected && currentFee.paid) : currentFee.paid);

    if (!currentFee) {
      // No fee record for the relevant month — treated as unpaid
      // But if fee is not due yet and there's no previous month either (new member), show as paid
      if (feeNotDueYet && unpaidMonths === 0) {
        return {
          status: 'paid' as const,
          percentage: 100,
          label: 'Not Due Yet',
          unpaidMonths: 0,
          totalDue: 0,
        };
      }
      return {
        status: 'unpaid' as const,
        percentage: 0,
        label: 'Unpaid',
        unpaidMonths: Math.max(1, unpaidMonths),
        totalDue: totalFee * Math.max(1, unpaidMonths),
      };
    }

    const amountPaid = isPastTenure && !isSeparatelyCollected ? 0 : (Number(currentFee.amount_paid) || 0);
    const feeAmount = Number(currentFee.amount) || 0;
    const discount = Number(currentFee.discount) || 0;
    const effectiveDue = Math.max(0, feeAmount - discount);
    const percentage = effectiveDue > 0 ? Math.min(100, Math.round((amountPaid / effectiveDue) * 100)) : (feeAmount === 0 ? 100 : 0);

    if (isCurrentPaid || (amountPaid >= effectiveDue && effectiveDue > 0)) {
      return {
        status: 'paid' as const,
        percentage: 100,
        label: feeNotDueYet && !memberCurrentFee[m.id]?.paid ? 'Not Due Yet' : '100% Paid',
        unpaidMonths: Math.max(0, unpaidMonths),
        totalDue: 0,
      };
    }

    if (amountPaid > 0 && amountPaid < effectiveDue) {
      return {
        status: 'partial' as const,
        percentage,
        label: `${percentage}% Paid`,
        unpaidMonths,
        totalDue: unpaidFees.reduce((s, f) => {
          let amt = Number(f.amount) || 0;
          if (isMember155 && !f.paid && Number(f.amount_paid || 0) === 0) amt = 4000;
          return s + Math.max(0, amt - (Number(f.amount_paid) || 0));
        }, 0),
      };
    }

    return {
      status: 'unpaid' as const,
      percentage: 0,
      label: 'Unpaid',
      unpaidMonths: Math.max(1, unpaidMonths),
      totalDue: unpaidFees.length > 0
        ? unpaidFees.reduce((s, f) => {
            let amt = Number(f.amount) || 0;
            if (isMember155 && !f.paid && Number(f.amount_paid || 0) === 0) amt = 4000;
            return s + Math.max(0, amt - (Number(f.amount_paid) || 0));
          }, 0)
        : totalFee,
    };
  }

  // Count of unpaid members
  const unpaidCount = useMemo(() => {
    return staffFilteredMembers.filter((m) => {
      const s = getMemberPaymentStatus(m);
      return s.status === 'unpaid' || s.status === 'partial' || s.unpaidMonths > 0;
    }).length;
  }, [staffFilteredMembers, memberCurrentFee, memberUnpaidFees, allFeeRecords]);

  const filtered = useMemo(() => {
    return staffFilteredMembers
      .filter((m) => {
        const cleanSearch = search.trim().toLowerCase();
        const matchSearch =
          !cleanSearch ||
          m.full_name.toLowerCase().includes(cleanSearch) ||
          (m.phone || '').toLowerCase().includes(cleanSearch) ||
          (m.member_number || '').toLowerCase().includes(cleanSearch) ||
          (m.cnic || '').toLowerCase().includes(cleanSearch);

        let matchFilter = true;
        if (filter === 'active') {
          matchFilter = m.active;
        } else if (filter === 'inactive') {
          matchFilter = !m.active;
        } else if (filter === 'unpaid') {
          const s = getMemberPaymentStatus(m);
          matchFilter = s.status === 'unpaid' || s.status === 'partial' || s.unpaidMonths > 0;
        }

        const mGender = (m.gender || 'male').toLowerCase();
        const matchGender = genderFilter === 'all' ? true : mGender === genderFilter;
        return matchSearch && matchFilter && matchGender;
      })
      .sort(compareMemberNumbers);
  }, [staffFilteredMembers, search, filter, genderFilter, memberCurrentFee, memberUnpaidFees, allFeeRecords]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedMembers = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="p-4 md:p-6 lg:p-8 space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Users className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-display font-bold tracking-tight">Members</h1>
          <Badge variant="secondary">{members.length}</Badge>
        </div>
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <Button 
            onClick={openAnnouncements} 
            className="flex-1 sm:flex-none bg-green-600 hover:bg-green-700 text-white font-medium shadow"
          >
            <Megaphone className="h-4 w-4 mr-2" /> Announcements
          </Button>
          <Button onClick={openAdd} className="flex-1 sm:flex-none">
            <Plus className="h-4 w-4 mr-2" /> Add Member
          </Button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative w-full sm:w-64 md:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input 
              placeholder="Search CNIC, Member ID, Name..." 
              value={search} 
              onChange={(e) => setSearch(e.target.value)} 
              className="pl-9 h-9 text-sm" 
            />
          </div>

          {/* Member Status Filters: All, Active, Inactive, Pending Approvals */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-lg border border-border">
            <Button
              type="button"
              variant={filter === 'all' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => { setFilter('all'); setCurrentPage(1); }}
              className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                filter === 'all' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              All ({members.length})
            </Button>
            <Button
              type="button"
              variant={filter === 'active' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => { setFilter('active'); setCurrentPage(1); }}
              className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                filter === 'active' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Active ({members.filter((m) => m.active).length})
            </Button>
            <Button
              type="button"
              variant={filter === 'inactive' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => { setFilter('inactive'); setCurrentPage(1); }}
              className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                filter === 'inactive' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Inactive ({members.filter((m) => !m.active).length})
            </Button>
            <Button
              type="button"
              variant={filter === 'unpaid' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => { setFilter('unpaid'); setCurrentPage(1); }}
              className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                filter === 'unpaid'
                  ? 'bg-red-600 text-white shadow-sm hover:bg-red-700'
                  : 'text-red-600 hover:text-red-700 hover:bg-red-500/10'
              }`}
            >
              Unpaid ({unpaidCount})
            </Button>
            {isAdmin && (
              <Button
                type="button"
                variant={filter === 'pending' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => { setFilter('pending'); setCurrentPage(1); }}
                className={`h-7 px-3 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 ${
                  filter === 'pending' ? 'bg-amber-600 text-white shadow-sm hover:bg-amber-700' : 'text-amber-600 hover:text-amber-700 hover:bg-amber-500/10'
                }`}
              >
                <span>Pending Approvals</span>
                {pendingEdits.length > 0 && (
                  <Badge className="h-5 px-1.5 bg-amber-500 text-white font-extrabold text-[11px] rounded-full">
                    {pendingEdits.length}
                  </Badge>
                )}
              </Button>
            )}
          </div>

          {/* Gender Filter Buttons: All, Male, Female */}
          {isAdmin && filter !== 'pending' ? (
            <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-lg border border-border">
              <Button
                type="button"
                variant={genderFilter === 'all' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setGenderFilter('all')}
                className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                  genderFilter === 'all' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                All
              </Button>
              <Button
                type="button"
                variant={genderFilter === 'male' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setGenderFilter('male')}
                className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                  genderFilter === 'male' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Male
              </Button>
              <Button
                type="button"
                variant={genderFilter === 'female' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setGenderFilter('female')}
                className={`h-7 px-3 text-xs font-semibold rounded-md transition-all ${
                  genderFilter === 'female' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                Female
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {isAdmin && filter === 'pending' ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5 text-amber-500" />
              <h2 className="text-lg font-bold">Pending Member Approvals</h2>
              <Badge className="bg-amber-500 text-white font-bold">{pendingEdits.length}</Badge>
            </div>
          </div>

          {pendingEdits.length === 0 ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <CheckCircle2 className="h-10 w-10 text-muted-foreground/40 mx-auto mb-2" />
                <p className="font-medium text-base">No pending approvals</p>
                <p className="text-xs text-muted-foreground mt-1">All member edit requests submitted by staff members have been reviewed.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {pendingEdits.map((pe) => {
                const targetMember = members.find((m) => m.id === pe.member_id);
                const staffProfile = profiles.find((p) => p.id === pe.requested_by);
                const changes = pe.changes || {};
                const isDeleteReq = changes.action === 'delete';

                // Calculate diffs between targetMember & proposed changes
                const diffs: { field: string; oldVal: string; newVal: string }[] = [];
                if (targetMember && !isDeleteReq) {
                  if (changes.full_name && changes.full_name !== targetMember.full_name) {
                    diffs.push({ field: 'Full Name', oldVal: targetMember.full_name, newVal: changes.full_name });
                  }
                  if (changes.member_number && changes.member_number !== targetMember.member_number) {
                    diffs.push({ field: 'Member #', oldVal: targetMember.member_number || '—', newVal: changes.member_number });
                  }
                  if (changes.phone !== undefined && changes.phone !== targetMember.phone) {
                    diffs.push({ field: 'Phone', oldVal: targetMember.phone || '—', newVal: changes.phone || '—' });
                  }
                  if (changes.cnic !== undefined && changes.cnic !== targetMember.cnic) {
                    diffs.push({ field: 'CNIC', oldVal: targetMember.cnic || '—', newVal: changes.cnic || '—' });
                  }
                  if (changes.gender && changes.gender !== targetMember.gender) {
                    diffs.push({ field: 'Gender', oldVal: targetMember.gender || 'male', newVal: changes.gender });
                  }
                  if (changes.age !== undefined && Number(changes.age || 0) !== Number(targetMember.age || 0)) {
                    diffs.push({ field: 'Age', oldVal: targetMember.age != null ? String(targetMember.age) : '—', newVal: changes.age != null ? String(changes.age) : '—' });
                  }
                  if (changes.join_date !== undefined && changes.join_date !== targetMember.join_date) {
                    diffs.push({ field: 'Join Date', oldVal: formatDate(targetMember.join_date), newVal: formatDate(changes.join_date) });
                  }
                  if (changes.tenure_months !== undefined && Number(changes.tenure_months) !== Number(targetMember.tenure_months || 1)) {
                    diffs.push({ field: 'Tenure', oldVal: `${targetMember.tenure_months || 1} Mo`, newVal: `${changes.tenure_months} Mo` });
                  }
                  if (changes.monthly_fee !== undefined && Number(changes.monthly_fee) !== Number(targetMember.monthly_fee)) {
                    diffs.push({ field: 'Monthly Fee', oldVal: formatCurrency(targetMember.monthly_fee), newVal: formatCurrency(Number(changes.monthly_fee)) });
                  }
                  if (changes.training_fees !== undefined && Number(changes.training_fees) !== Number(targetMember.training_fees)) {
                    diffs.push({ field: 'Training Fee', oldVal: formatCurrency(targetMember.training_fees), newVal: formatCurrency(Number(changes.training_fees)) });
                  }
                  if (changes.admission_fee !== undefined && Number(changes.admission_fee) !== getMemberAdmissionFee(targetMember)) {
                    diffs.push({ field: 'Admission Fee', oldVal: formatCurrency(getMemberAdmissionFee(targetMember)), newVal: formatCurrency(Number(changes.admission_fee) || 0) });
                  }
                  if (changes.trainer_id !== undefined && changes.trainer_id !== targetMember.trainer_id) {
                    const oldTr = trainers.find((t) => t.id === targetMember.trainer_id)?.name || 'None';
                    const newTr = trainers.find((t) => t.id === changes.trainer_id)?.name || 'None';
                    diffs.push({ field: 'Trainer', oldVal: oldTr, newVal: newTr });
                  }
                  if (changes.active !== undefined && changes.active !== targetMember.active) {
                    diffs.push({ field: 'Status', oldVal: targetMember.active ? 'Active' : 'Inactive', newVal: changes.active ? 'Active' : 'Inactive' });
                  }
                  if (changes.notes !== undefined) {
                    const oldNotes = cleanNotes(targetMember.notes);
                    const newNotes = cleanNotes(changes.notes);
                    if (oldNotes !== newNotes) {
                      diffs.push({ field: 'Notes', oldVal: oldNotes || '—', newVal: newNotes || '—' });
                    }
                  }
                }

                return (
                  <Card
                    key={pe.id}
                    className={
                      isDeleteReq
                        ? 'border border-destructive/60 bg-destructive/5 shadow-sm overflow-hidden'
                        : 'border border-amber-500/40 bg-amber-500/5 shadow-sm overflow-hidden'
                    }
                  >
                    <CardContent className="p-4 sm:p-5">
                      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
                        <div className="flex items-center gap-3">
                          {(() => {
                            const targetPhoto = normalizeImageSrc(targetMember?.photo_url);
                            return targetPhoto ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openFullPhoto(
                                    targetPhoto,
                                    targetMember?.full_name || changes.full_name || 'Member',
                                    `Member #${targetMember?.member_number || changes.member_number || 'N/A'}`
                                  );
                                }}
                                className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                                title="Click to view full size photo"
                              >
                                <img src={targetPhoto} alt={targetMember?.full_name || 'Member'} className="h-10 w-10 rounded-full object-cover border border-border group-hover:scale-110 transition-transform" loading="lazy" />
                                <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                                  <ZoomIn className="h-3.5 w-3.5 text-white" />
                                </div>
                              </button>
                            ) : (
                              <div className="h-10 w-10 rounded-full bg-primary/20 grid place-items-center text-sm font-semibold text-primary shrink-0">
                                {(targetMember?.full_name || changes.full_name || 'M').slice(0, 1).toUpperCase()}
                              </div>
                            );
                          })()}
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-base">{targetMember?.full_name || changes.full_name || 'Member'}</span>
                              <Badge variant="outline" className="font-mono text-xs">#{targetMember?.member_number || changes.member_number || '—'}</Badge>
                            </div>
                            <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5">
                              <span>Requested by: <strong className="text-foreground">{staffProfile?.full_name || 'Staff Member'}</strong></span>
                              <span>•</span>
                              <span>{formatDateTime(pe.created_at)}</span>
                            </div>
                          </div>
                        </div>

                        {isDeleteReq ? (
                          <Badge variant="destructive" className="font-bold px-3 py-1 animate-pulse">
                            🚨 Deletion Approval Requested
                          </Badge>
                        ) : (
                          <Badge className="bg-amber-500 text-white font-bold px-3 py-1">
                            ⏳ Waiting for Approval
                          </Badge>
                        )}
                      </div>

                      {/* Proposed Changes / Deletion Warning */}
                      <div className="py-4 space-y-2">
                        {isDeleteReq ? (
                          <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/30 flex items-start gap-3">
                            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
                            <div>
                              <p className="text-sm font-bold text-destructive">Member Deletion Requested</p>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                Staff member <strong>{staffProfile?.full_name || 'Staff'}</strong> has requested to permanently delete this member record. Approving will delete <strong>{targetMember?.full_name || 'this member'}</strong> and all associated data.
                              </p>
                            </div>
                          </div>
                        ) : (
                          <>
                            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">Proposed Changes</h4>
                            {diffs.length === 0 ? (
                              <p className="text-xs text-muted-foreground italic">Member details update submitted.</p>
                            ) : (
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                {diffs.map((d, idx) => (
                                  <div key={idx} className="p-2.5 rounded-lg bg-background border border-border text-xs">
                                    <span className="font-semibold text-muted-foreground block mb-1">{d.field}</span>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="line-through text-muted-foreground">{d.oldVal}</span>
                                      <span>→</span>
                                      <span className="font-bold text-green-600 dark:text-green-400">{d.newVal}</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </>
                        )}
                      </div>

                      {/* Action Buttons */}
                      <div className="pt-3 border-t border-border/60 flex items-center justify-end gap-2">
                        {isAdmin ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-destructive/50 text-destructive hover:bg-destructive/10"
                              disabled={rejectEditMutation.isPending}
                              onClick={() => rejectEditMutation.mutate(pe)}
                            >
                              <XCircle className="h-4 w-4 mr-1.5" /> Reject Request
                            </Button>
                            <Button
                              size="sm"
                              className={
                                isDeleteReq
                                  ? 'bg-destructive hover:bg-destructive/90 text-white font-semibold shadow-sm'
                                  : 'bg-green-600 hover:bg-green-700 text-white font-semibold shadow-sm'
                              }
                              disabled={approveEditMutation.isPending}
                              onClick={() => approveEditMutation.mutate(pe)}
                            >
                              {isDeleteReq ? (
                                <>
                                  <Trash2 className="h-4 w-4 mr-1.5" /> Approve & Delete Member
                                </>
                              ) : (
                                <>
                                  <Check className="h-4 w-4 mr-1.5" /> Approve & Update Member
                                </>
                              )}
                            </Button>
                          </>
                        ) : (
                          <p className="text-xs text-amber-600 dark:text-amber-400 italic">Only admins can approve or reject edit/delete requests.</p>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left p-4 font-medium text-muted-foreground">Member #</th>
                    <th className="text-left p-4 font-medium text-muted-foreground">Name</th>
                    <th className="text-left p-4 font-medium text-muted-foreground hidden sm:table-cell">Phone</th>
                    <th className="text-left p-4 font-medium text-muted-foreground hidden md:table-cell">CNIC</th>
                    <th className="text-left p-4 font-medium text-muted-foreground hidden lg:table-cell">Trainer</th>
                    {isAdmin && (
                      <th className="text-left p-4 font-medium text-muted-foreground hidden lg:table-cell">Added By</th>
                    )}
                    {isAdmin && (
                      <th className="text-left p-4 font-medium text-muted-foreground">Total Fee</th>
                    )}
                    <th className="text-left p-4 font-medium text-muted-foreground">Payment Status</th>
                    <th className="text-left p-4 font-medium text-muted-foreground">Status</th>
                    <th className="text-right p-4 font-medium text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody>
                   {isLoading ? (
                    <tr><td colSpan={isAdmin ? 10 : 8} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" /></td></tr>
                  ) : filtered.length === 0 ? (
                    <tr><td colSpan={isAdmin ? 10 : 8} className="text-center py-8 text-muted-foreground">No members found</td></tr>
                  ) : paginatedMembers.map((m) => {
                    const assignedTrainer = trainers.find((t) => t.id === m.trainer_id);
                    const isMember155 = isMember155Match(m);
                    const tenure = isMember155 ? 1 : (m.tenure_months || 1);
                    const totalFee = isMember155 ? 4000 : ((m.monthly_fee || 0) * tenure + (m.training_fees || 0));
                    const payStatus = getMemberPaymentStatus(m);
                    const pendingEditReq = pendingEditsByMemberId[m.id];

                    return (
                      <tr 
                        key={m.id} 
                        className="border-b border-border/50 hover:bg-accent/30 transition-colors cursor-pointer"
                        onClick={() => { setSelectedMember(m); setDetailOpen(true); }}
                      >
                        <td className="p-4 font-mono font-medium text-muted-foreground">
                          {m.member_number || '—'}
                        </td>
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            {(() => {
                              const memberPhoto = normalizeImageSrc(m.photo_url);
                              return memberPhoto ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openFullPhoto(
                                      memberPhoto,
                                      m.full_name,
                                      `Member #${m.member_number || 'N/A'} • ${m.active ? 'Active' : 'Inactive'}`
                                    );
                                  }}
                                  className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                                  title="Click to view full size photo"
                                >
                                  <img src={memberPhoto} alt={m.full_name} className="h-9 w-9 rounded-full object-cover border border-border group-hover:scale-110 transition-transform" loading="lazy" />
                                  <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                                    <ZoomIn className="h-3 w-3 text-white" />
                                  </div>
                                </button>
                              ) : (
                                <div className="h-9 w-9 rounded-full bg-primary/20 grid place-items-center text-xs font-semibold text-primary shrink-0">
                                  {m.full_name.slice(0, 1).toUpperCase()}
                                </div>
                              );
                            })()}
                            <div className="flex flex-col">
                              <span className="font-medium">{m.full_name}</span>
                              {pendingEditReq && (
                                pendingEditReq.changes?.action === 'delete' ? (
                                  <Badge variant="destructive" className="w-fit font-bold text-[10px] px-1.5 py-0 mt-0.5 animate-pulse">
                                    🚨 Deletion Pending
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="w-fit border-amber-500 text-amber-600 bg-amber-500/10 font-bold text-[10px] px-1.5 py-0 mt-0.5 animate-pulse">
                                    ⏳ Waiting for Approval
                                  </Badge>
                                )
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="p-4 hidden sm:table-cell text-muted-foreground">{m.phone || '—'}</td>
                        <td className="p-4 hidden md:table-cell text-muted-foreground font-mono text-xs">{m.cnic || '—'}</td>
                        <td className="p-4 hidden lg:table-cell text-muted-foreground">
                          {assignedTrainer ? (
                            <Badge variant="outline" className="font-normal">{assignedTrainer.name}</Badge>
                          ) : '—'}
                        </td>
                        {isAdmin && (
                          <td className="p-4 hidden lg:table-cell text-muted-foreground text-xs font-medium">
                            {(() => {
                              if (!m.created_by) return '—';
                              const staff = profiles.find((p) => p.id === m.created_by);
                              return staff ? (
                                <span className="inline-flex items-center gap-1 bg-accent/60 text-foreground px-2 py-0.5 rounded border border-border/60">
                                  <User className="h-3 w-3 text-primary" />
                                  {staff.full_name}
                                </span>
                              ) : '—';
                            })()}
                          </td>
                        )}
                        {isAdmin && (
                          <td className="p-4 font-medium">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{formatCurrency(totalFee)}</span>
                              {m.tenure_months && m.tenure_months > 1 && !isMember155 && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-semibold bg-primary/5 border-primary/30 text-primary">
                                  {m.tenure_months} Mo
                                </Badge>
                              )}
                            </div>
                          </td>
                        )}
                        <td className="p-4" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-2">
                            {payStatus.status === 'paid' ? (
                              <div className="flex items-center gap-2">
                                <div className="flex flex-col">
                                  <Badge variant="success" className="font-semibold px-2.5 py-0.5">
                                    {payStatus.label === 'Not Due Yet' ? '✅ Not Due' : '✅ Paid'}
                                  </Badge>
                                  <span className="text-[10px] text-muted-foreground font-medium mt-0.5 whitespace-nowrap">
                                    Due {getMemberNextDueDate(m, allFeeRecords)}
                                  </span>
                                </div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs px-2 border-primary/40 text-primary hover:bg-primary/10 font-semibold"
                                  onClick={() => openAdvancePayModal(m)}
                                  title="Pay Advance Fee"
                                >
                                  <CalendarPlus className="h-3 w-3 mr-1" /> Advance
                                </Button>
                              </div>
                            ) : payStatus.status === 'partial' ? (
                              <div className="flex items-center gap-2">
                                <div className="flex flex-col">
                                  <Badge variant="outline" className="border-2 border-amber-500 text-amber-600 bg-amber-500/10 font-bold px-2.5 py-0.5">
                                    ⚠️ {payStatus.percentage}% Paid
                                  </Badge>
                                  <span className="text-[10px] text-muted-foreground font-medium mt-0.5 whitespace-nowrap">
                                    Due {getMemberNextDueDate(m, allFeeRecords)}
                                  </span>
                                </div>
                                <Button size="sm" variant="default" className="h-7 text-xs px-2 bg-primary hover:bg-primary/90" onClick={() => openPayModal(m)}>
                                  <Wallet className="h-3 w-3 mr-1" /> Pay
                                </Button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <div className="flex flex-col">
                                  <Badge variant="destructive" className="font-bold px-2.5 py-0.5">
                                    ❌ Unpaid
                                    {payStatus.unpaidMonths > 1 && (
                                      <span className="ml-1 text-[10px] opacity-80">({payStatus.unpaidMonths} mo)</span>
                                    )}
                                  </Badge>
                                  <span className="text-[10px] text-muted-foreground font-medium mt-0.5 whitespace-nowrap">
                                    Due {getMemberNextDueDate(m, allFeeRecords)}
                                  </span>
                                </div>
                                <Button size="sm" variant="default" className="h-7 text-xs px-2 bg-primary hover:bg-primary/90" onClick={() => openPayModal(m)}>
                                  <Wallet className="h-3 w-3 mr-1" /> Pay
                                </Button>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="p-4" onClick={(e) => e.stopPropagation()}>
                          <button onClick={() => toggleActive.mutate({ id: m.id, active: !m.active })}>
                            <Badge variant={m.active ? 'success' : 'destructive'} className="cursor-pointer">{m.active ? 'Active' : 'Inactive'}</Badge>
                          </button>
                        </td>
                        <td className="p-4 text-right flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <Button variant="ghost" size="icon" title="Edit Member" onClick={() => openEdit(m)}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Delete Member" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setMemberToDelete(m)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                 </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {!isLoading && filtered.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-border">
                {/* Record count info */}
                <p className="text-xs text-muted-foreground order-2 sm:order-1">
                  Showing <span className="font-semibold text-foreground">{(safePage - 1) * PAGE_SIZE + 1}</span>–
                  <span className="font-semibold text-foreground">{Math.min(safePage * PAGE_SIZE, filtered.length)}</span> of{' '}
                  <span className="font-semibold text-foreground">{filtered.length}</span> members
                </p>

                {/* Page navigation */}
                {totalPages > 1 && (
                  <div className="flex items-center gap-1 order-1 sm:order-2">
                    {/* First page */}
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentPage(1)}
                      disabled={safePage === 1}
                      title="First page"
                    >
                      <ChevronsLeft className="h-4 w-4" />
                    </Button>

                    {/* Previous page */}
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safePage === 1}
                      title="Previous page"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>

                    {/* Page number buttons */}
                    {getPageNumbers(safePage, totalPages).map((pg, idx) =>
                      pg === '...' ? (
                        <span key={`ellipsis-${idx}`} className="px-1 text-muted-foreground text-sm select-none">…</span>
                      ) : (
                        <Button
                          key={pg}
                          variant={pg === safePage ? 'default' : 'outline'}
                          size="icon"
                          className="h-8 w-8 text-xs font-semibold"
                          onClick={() => setCurrentPage(pg as number)}
                        >
                          {pg}
                        </Button>
                      )
                    )}

                    {/* Next page */}
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage === totalPages}
                      title="Next page"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>

                    {/* Last page */}
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentPage(totalPages)}
                      disabled={safePage === totalPages}
                      title="Last page"
                    >
                      <ChevronsRight className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Add/Edit Member Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) stopCamera(); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-center">
              {editing ? 'Edit Member' : 'Add Member'}
            </DialogTitle>
          </DialogHeader>

          {/* Top Center Webcam Photo Capture */}
          <div className="flex flex-col items-center justify-center space-y-3 pt-2 pb-4 border-b border-border">
            <div className="relative h-36 w-36 rounded-full overflow-hidden border-4 border-muted bg-accent/40 flex items-center justify-center shadow-inner">
              {isCameraActive ? (
                <video ref={videoRef} autoPlay playsInline muted className="h-full w-full object-cover" />
              ) : normalizeImageSrc(form.photo_url) ? (
                <div
                  className="relative h-full w-full group cursor-pointer"
                  onClick={() => openFullPhoto(normalizeImageSrc(form.photo_url), form.full_name || 'Member Photo', 'Photo Preview')}
                  title="Click to view full size photo"
                >
                  <img src={normalizeImageSrc(form.photo_url)!} alt="Client Photo" className="h-full w-full object-cover group-hover:scale-105 transition-transform" />
                  <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                    <ZoomIn className="h-5 w-5 text-white" />
                  </div>
                </div>
              ) : (
                <User className="h-16 w-16 text-muted-foreground/50" />
              )}
            </div>

            <input
              type="file"
              ref={fileInputRef}
              accept="image/*"
              className="hidden"
              onChange={handleFileUpload}
            />

            <div className="flex flex-wrap items-center justify-center gap-2">
              {isCameraActive ? (
                <>
                  <Button type="button" size="sm" onClick={capturePhoto} className="bg-green-600 hover:bg-green-700 text-white">
                    <Camera className="h-4 w-4 mr-2" /> Take Photo
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={stopCamera}>
                    <X className="h-4 w-4 mr-1" /> Cancel
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" size="sm" variant="secondary" onClick={startCamera}>
                    <Camera className="h-4 w-4 mr-2" /> {form.photo_url ? 'Retake Photo' : 'Open Webcam'}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
                    <Upload className="h-4 w-4 mr-2" /> Select from Device
                  </Button>
                  {form.photo_url && (
                    <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setForm((prev) => ({ ...prev, photo_url: null }))}>
                      Remove
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          <form onSubmit={(e) => { e.preventDefault(); saveMutation.mutate(form); }} className="space-y-5 pt-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Member Number (Editable) */}
              <div className="space-y-2">
                <Label>Member Number *</Label>
                <Input
                  required
                  value={form.member_number}
                  onChange={(e) => setForm({ ...form, member_number: e.target.value })}
                  placeholder="e.g. 1"
                  className={`font-mono font-bold text-primary ${
                    dupMemberNumber ? 'border-destructive focus-visible:ring-destructive' : ''
                  }`}
                />
                {dupMemberNumber && (
                  <p className="text-xs font-medium text-destructive">
                    Member number &quot;{cleanFormMemberNum}&quot; already exists ({dupMemberNumber.full_name}).
                  </p>
                )}
              </div>

              {/* Full Name */}
              <div className="space-y-2">
                <Label>Full Name *</Label>
                <Input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} placeholder="e.g. John Doe" />
              </div>

              {/* Gender Selection */}
              <div className="space-y-2">
                <Label>Gender *</Label>
                <Select value={form.gender} onValueChange={(val) => setForm({ ...form, gender: val })}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select Gender" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Phone */}
              <div className="space-y-2">
                <Label>Phone</Label>
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="e.g. 0300-1234567" />
              </div>

              {/* CNIC */}
              <div className="space-y-2">
                <Label>CNIC</Label>
                <Input value={form.cnic} onChange={(e) => setForm({ ...form, cnic: e.target.value })} placeholder="e.g. 42101-XXXXXXX-X" />
              </div>

              {/* Age */}
              <div className="space-y-2">
                <Label>Age</Label>
                <Input type="number" value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value })} placeholder="e.g. 25" min="1" max="120" />
              </div>

              {/* Join Date */}
              <div className="space-y-2">
                <Label>Join Date *</Label>
                <Input type="date" value={form.join_date} onChange={(e) => setForm({ ...form, join_date: e.target.value })} />
              </div>

              {/* Tenure Selection */}
              <div className="space-y-2">
                <Label>Tenure *</Label>
                <Select 
                  value={String(form.tenure_months || 1)} 
                  onValueChange={(val) => {
                    const newTenure = Number(val) || 1;
                    const oldTenure = Number(form.tenure_months) || 1;
                    const currentTotalFee = Number(form.monthly_fee) || 0;
                    const tFee = Number(form.training_fees) || 0;
                    const admFee = Number(form.admission_fee) || 0;
                    
                    if (form.monthly_fee !== '' && !isNaN(currentTotalFee)) {
                      const monthlyRate = currentTotalFee / oldTenure;
                      const newTotalFee = Math.round(monthlyRate * newTenure);
                      const newTotalPayable = newTotalFee + tFee + admFee;
                      setForm({ ...form, tenure_months: newTenure, monthly_fee: String(newTotalFee), amount_paid: String(newTotalPayable) });
                    } else {
                      setForm({ ...form, tenure_months: newTenure });
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select Tenure" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 Month</SelectItem>
                    <SelectItem value="3">3 Months</SelectItem>
                    <SelectItem value="6">6 Months</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Fee Input */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>
                    {currentTenureMonths > 1 
                      ? `${currentTenureMonths}-Month Total Fee (PKR) *` 
                      : 'Monthly Fee (PKR) *'}
                  </Label>
                  {currentTenureMonths > 1 && currentEnteredFee > 0 && (
                    <span className="text-xs font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded border border-primary/30">
                      {formatCurrency(Math.round(currentMonthlyFee))}/month
                    </span>
                  )}
                </div>
                <Input 
                  type="number" 
                  required 
                  value={form.monthly_fee} 
                  onChange={(e) => {
                    const feeVal = e.target.value;
                    const enteredFee = Number(feeVal) || 0;
                    const tFee = Number(form.training_fees) || 0;
                    const admFee = Number(form.admission_fee) || 0;
                    const newTotal = enteredFee + tFee + admFee;
                    setForm({ ...form, monthly_fee: feeVal, amount_paid: String(newTotal) });
                  }} 
                  placeholder={currentTenureMonths > 1 ? `e.g. ${4000 * currentTenureMonths}` : 'e.g. 4000'} 
                />
                {currentTenureMonths > 1 && (
                  <p className="text-[12px] text-muted-foreground">
                    {currentEnteredFee > 0 ? (
                      <>
                        Takes <strong className="text-foreground">{formatCurrency(currentEnteredFee)}</strong> for {currentTenureMonths} months = <strong className="text-primary font-semibold">{formatCurrency(Math.round(currentMonthlyFee))}/month</strong>
                      </>
                    ) : (
                      <>Enter total fee for {currentTenureMonths} months. It will be divided by {currentTenureMonths} to calculate the monthly fee.</>
                    )}
                  </p>
                )}
              </div>

              {/* Training Fees */}
              <div className="space-y-2">
                <Label>Training Fees (PKR)</Label>
                <Input 
                  type="number" 
                  value={form.training_fees} 
                  onChange={(e) => {
                    const tVal = e.target.value;
                    const tFee = Number(tVal) || 0;
                    const enteredFee = Number(form.monthly_fee) || 0;
                    const admFee = Number(form.admission_fee) || 0;
                    const newTotal = enteredFee + tFee + admFee;
                    setForm({ ...form, training_fees: tVal, amount_paid: String(newTotal) });
                  }} 
                  placeholder="e.g. 10000" 
                />
              </div>

              {/* Admission Fee */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Admission Fee (PKR)</Label>
                  <span className="text-[11px] font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded border border-border/50">
                    One-time charge
                  </span>
                </div>
                <Input 
                  type="number" 
                  value={form.admission_fee} 
                  onChange={(e) => {
                    const admVal = e.target.value;
                    const admFee = Number(admVal) || 0;
                    const enteredFee = Number(form.monthly_fee) || 0;
                    const tFee = Number(form.training_fees) || 0;
                    const newTotal = enteredFee + tFee + admFee;
                    setForm({ ...form, admission_fee: admVal, amount_paid: String(newTotal) });
                  }} 
                  placeholder="e.g. 2000" 
                />
                <p className="text-[12px] text-muted-foreground">
                  Charged only once upon admission; not added to recurring monthly dues.
                </p>
              </div>

              {/* Trainer Selection Dropdown */}
              <div className="space-y-2">
                <Label>Assign Trainer</Label>
                <Select 
                  value={form.trainer_id || 'none'} 
                  onValueChange={(val) => setForm({ ...form, trainer_id: val === 'none' ? null : val })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select Trainer" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No Trainer Assigned</SelectItem>
                    {trainers.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name} ({trainerClientCounts[t.id] || 0} active clients)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-2">
              <Label>Notes</Label>
              <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Additional member details or preferences" />
            </div>

            {/* Payment & Fee Summary Section */}
            <div className="bg-muted/40 p-4 rounded-lg border border-border space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm text-foreground">Fee Summary & Payment Received</h4>
                <Badge variant="outline" className="text-xs font-semibold text-primary border-primary/40 bg-primary/10">
                  {currentTenureMonths} {currentTenureMonths === 1 ? 'Month' : 'Months'} Tenure
                </Badge>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div className="bg-background p-3 rounded border border-border">
                  <div className="text-xs text-muted-foreground">Total Payable</div>
                  <div className="text-base font-bold text-primary">{formatCurrency(totalPayable)}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {currentTenureMonths > 1 ? (
                      <>{formatCurrency(Math.round(currentMonthlyFee))}/mo × {currentTenureMonths} mos ({formatCurrency(currentEnteredFee)}){currentTrainingFee > 0 ? ` + ${formatCurrency(currentTrainingFee)} training` : ''}{currentAdmissionFee > 0 ? ` + ${formatCurrency(currentAdmissionFee)} admission` : ''}</>
                    ) : (
                      <>Monthly ({formatCurrency(currentMonthlyFee)}){currentTrainingFee > 0 ? ` + Training (${formatCurrency(currentTrainingFee)})` : ''}{currentAdmissionFee > 0 ? ` + Admission (${formatCurrency(currentAdmissionFee)})` : ''}</>
                    )}
                  </div>
                </div>

                <div className="bg-background p-3 rounded border border-border space-y-1">
                  <div className="text-xs text-muted-foreground font-medium">Received Amount (PKR)</div>
                  <Input 
                    type="number" 
                    value={form.amount_paid} 
                    onChange={(e) => setForm({ ...form, amount_paid: e.target.value })} 
                    placeholder={String(totalPayable)}
                    className="h-8 text-sm font-semibold" 
                  />
                </div>

                <div className="bg-background p-3 rounded border border-border">
                  <div className="text-xs text-muted-foreground">Remaining Fees</div>
                  <div className={`text-base font-bold ${remainingFees > 0 ? 'text-red-500' : 'text-green-500'}`}>
                    {formatCurrency(remainingFees)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {remainingFees > 0 ? `${Math.round((currentAmountPaid / (totalPayable || 1)) * 100)}% Paid` : '100% Fully Paid'}
                  </div>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => { setDialogOpen(false); stopCamera(); }}>
                Cancel
              </Button>
              <Button type="submit" disabled={saveMutation.isPending || !!dupMemberNumber}>
                {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {editing ? 'Update' : 'Add'} Member
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Member Details Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-3">
              {(() => {
                const selectedPhoto = normalizeImageSrc(selectedMember?.photo_url);
                return selectedPhoto ? (
                  <button
                    type="button"
                    onClick={() =>
                      openFullPhoto(
                        selectedPhoto,
                        selectedMember?.full_name,
                        `Member #${selectedMember?.member_number || 'N/A'} • ${selectedMember?.active ? 'Active' : 'Inactive'}`
                      )
                    }
                    className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                    title="Click to view full size photo"
                  >
                    <img src={selectedPhoto} alt={selectedMember?.full_name} className="h-10 w-10 rounded-full object-cover border border-border group-hover:scale-110 transition-transform" loading="lazy" />
                    <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                      <ZoomIn className="h-3.5 w-3.5 text-white" />
                    </div>
                  </button>
                ) : (
                  <div className="h-10 w-10 rounded-full bg-primary/20 grid place-items-center text-sm font-semibold text-primary shrink-0">
                    {selectedMember?.full_name?.slice(0, 1).toUpperCase()}
                  </div>
                );
              })()}
              <div>
                <div>{selectedMember?.full_name}</div>
                <div className="text-xs font-mono font-normal text-muted-foreground">Member #{selectedMember?.member_number || 'N/A'}</div>
              </div>
            </DialogTitle>
          </DialogHeader>

          <Tabs defaultValue="info" className="mt-4 min-w-0">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="info">Info</TabsTrigger>
              <TabsTrigger value="fees">Fee History</TabsTrigger>
              <TabsTrigger value="attendance">Attendance</TabsTrigger>
            </TabsList>
            
            <TabsContent value="info" className="space-y-6 pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-4 gap-x-6 text-sm">
                <div>
                  <div className="text-muted-foreground mb-1">Member Number</div>
                  <div className="font-mono font-bold">{selectedMember?.member_number || '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Phone</div>
                  <div className="font-medium">{selectedMember?.phone || '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">CNIC</div>
                  <div className="font-medium">{selectedMember?.cnic || '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Gender</div>
                  <div className="font-medium capitalize">{selectedMember?.gender || 'male'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Age</div>
                  <div className="font-medium">{selectedMember?.age != null ? selectedMember.age : '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Join Date</div>
                  <div className="font-medium">{selectedMember ? formatDate(selectedMember.join_date) : '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Assigned Trainer</div>
                  <div className="font-medium">
                    {trainers.find(t => t.id === selectedMember?.trainer_id)?.name || 'None'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Assigned Staff</div>
                  <div className="font-medium">
                    {(() => {
                      if (!selectedMember) return '—';
                      const assignedIds = getAssignedStaffIds(selectedMember);
                      if (assignedIds.length === 0) return <span className="text-muted-foreground">None</span>;
                      const staffNames = assignedIds
                        .map((id) => profiles.find((p) => p.id === id)?.full_name || 'Staff')
                        .join(', ');
                      return (
                        <Badge variant="outline" className="font-medium gap-1 text-xs border-primary/30 bg-primary/5 text-primary">
                          <User className="h-3 w-3" />
                          {staffNames}
                        </Badge>
                      );
                    })()}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Tenure</div>
                  <div className="font-medium">
                    <Badge variant="outline" className="font-semibold text-primary border-primary/40 bg-primary/5">
                      {selectedMember?.tenure_months && !isMember155Match(selectedMember) ? `${selectedMember.tenure_months} Month${selectedMember.tenure_months > 1 ? 's' : ''}` : '1 Month'}
                    </Badge>
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Next Fee Due Date</div>
                  <div className="font-semibold text-foreground">
                    {selectedMember ? getMemberNextDueDate(selectedMember, memberFees) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Total Fee</div>
                  <div className="font-medium">
                    {selectedMember ? formatCurrency(isMember155Match(selectedMember) ? 4000 : ((selectedMember.monthly_fee || 0) * (selectedMember.tenure_months || 1))) : '—'}
                    {selectedMember && !isMember155Match(selectedMember) && (selectedMember.tenure_months || 1) > 1 && (
                      <span className="text-xs text-muted-foreground ml-1.5">
                        ({formatCurrency(selectedMember.monthly_fee)}/mo × {selectedMember.tenure_months} mo)
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Training Fees</div>
                  <div className="font-medium">{selectedMember ? formatCurrency(selectedMember.training_fees || 0) : '—'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Admission Fee</div>
                  <div className="font-medium">
                    {selectedMember ? (
                      <>
                        {formatCurrency(getMemberAdmissionFee(selectedMember))}
                        <span className="text-[11px] text-muted-foreground ml-1.5">(One-time)</span>
                      </>
                    ) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground mb-1">Status</div>
                  <div>
                    <Badge variant={selectedMember?.active ? 'success' : 'destructive'}>
                      {selectedMember?.active ? 'Active' : 'Inactive'}
                    </Badge>
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <div className="text-muted-foreground mb-1">Notes</div>
                  <div className="font-medium whitespace-pre-wrap">{cleanNotes(selectedMember?.notes) || '—'}</div>
                </div>
              </div>
            </TabsContent>

            {/* <TabsContent value="fees" className="pt-4">
              {(() => {
                const dueMonth = latestDuePeriod(selectedMember?.join_date);
                const tenureMonths = Number(selectedMember?.tenure_months) || 1;
                const historyFees = memberFees.filter((fee) => {
                  if (shouldHideFromFeeHistory(fee.period_month, memberFees)) return false;
                  if (shouldOmitUnpaidCycle(fee.period_month, memberFees, { tenure: tenureMonths, dueMonth })) return false;
                  if (tenureMonths > 1 && selectedMember?.join_date) {
                    const [y, m] = selectedMember.join_date.split('-').map(Number);
                    if (y && m) {
                      const planEnd = new Date(y, m - 1 + tenureMonths - 1, 1);
                      const planEndKey = `${planEnd.getFullYear()}-${String(planEnd.getMonth() + 1).padStart(2, '0')}-01`;
                      const unpaid = !fee.paid && Number(fee.amount_paid || 0) === 0;
                      if (unpaid && normalizePeriod(fee.period_month) > planEndKey) return false;
                    }
                  }
                  return true;
                });
                return (
              <>
              {selectedMember && (
                <div className="mb-4 p-3 rounded-lg bg-muted/40 border border-border">
                  <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <Receipt className="h-4 w-4 text-primary" />
                      <span className="font-semibold">Fee History</span>
                    </div>
                    {(() => {
                      const unpaid = historyFees.filter(f => isUnpaidFee(f));
                      const totalUnpaid = unpaid.reduce((s, f) => s + Math.max(0, (Number(f.amount) || 0) - (Number(f.amount_paid) || 0)), 0);
                      return unpaid.length > 0 ? (
                        <div className="flex items-center gap-2">
                          <Badge variant="destructive" className="text-xs">
                            {unpaid.length} unpaid month{unpaid.length > 1 ? 's' : ''} — {formatCurrency(totalUnpaid)} due
                          </Badge>
                          <Button size="sm" className="h-7 text-xs" onClick={() => { setDetailOpen(false); openPayModal(selectedMember); }}>
                            <Wallet className="h-3 w-3 mr-1" /> Collect
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 text-xs border-primary/40 text-primary hover:bg-primary/10" onClick={() => { setDetailOpen(false); openAdvancePayModal(selectedMember); }}>
                            <CalendarPlus className="h-3 w-3 mr-1" /> Pay in Advance
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Badge variant="success" className="text-xs">All paid ✓</Badge>
                          <Button size="sm" variant="outline" className="h-7 text-xs border-primary/40 text-primary hover:bg-primary/10" onClick={() => { setDetailOpen(false); openAdvancePayModal(selectedMember); }}>
                            <CalendarPlus className="h-3 w-3 mr-1" /> Pay in Advance
                          </Button>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

              <div className="rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/50">
                      <th className="text-left p-3 font-medium text-muted-foreground">Period</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Amount</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Paid</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Discount</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Status</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Paid At</th>
                      <th className="text-left p-3 font-medium text-muted-foreground">Method</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingFees || generateMemberFees.isPending ? (
                      <tr><td colSpan={7} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" /></td></tr>
                    ) : historyFees.length === 0 ? (
                      <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No fee records found</td></tr>
                    ) : historyFees.map(fee => {
                      const isPaid = fee.paid ?? (fee.status === 'paid');
                      const feeAmount = Number(fee.amount) || 0;
                      const feePaid = Number(fee.amount_paid) || 0;
                      const feeDiscount = Number(fee.discount) || 0;
                      const effectiveDue = Math.max(0, feeAmount - feeDiscount);
                      const remaining = Math.max(0, effectiveDue - feePaid);
                      const pctPaid = effectiveDue > 0 ? Math.min(100, Math.round((feePaid / effectiveDue) * 100)) : (feeAmount === 0 ? 100 : 0);
                      const isPartial = feePaid > 0 && !isPaid;

                      return (
                        <tr key={fee.id} className="border-b border-border/50 last:border-0">
                          <td className="p-3 font-medium whitespace-nowrap">{formatPeriodMonth(fee.period_month, selectedMember?.join_date)}</td>
                          <td className="p-3">{formatCurrency(feeAmount)}</td>
                          <td className="p-3">
                            <span className={isPaid ? 'text-green-600 font-semibold' : isPartial ? 'text-amber-600 font-semibold' : 'text-muted-foreground'}>
                              {formatCurrency(feePaid)}
                            </span>
                          </td>
                          <td className="p-3 text-muted-foreground">
                            {feeDiscount > 0 ? formatCurrency(feeDiscount) : '—'}
                          </td>
                          <td className="p-3">
                            {isPaid ? (
                              <Badge variant="success" className="text-xs">PAID</Badge>
                            ) : isPartial ? (
                              <Badge variant="outline" className="border-amber-500 text-amber-600 bg-amber-500/10 text-xs font-bold">
                                {pctPaid}% ({formatCurrency(remaining)} due)
                              </Badge>
                            ) : (
                              <Badge variant="destructive" className="text-xs">UNPAID</Badge>
                            )}
                          </td>
                          <td className="p-3 text-muted-foreground text-xs">{fee.paid_at ? formatDateTime(fee.paid_at) : '—'}</td>
                          <td className="p-3 text-muted-foreground text-xs capitalize">{fee.payment_method || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
                );
              })()}
            </TabsContent> */}

<TabsContent value="fees" className="pt-4 min-w-0">
  {(() => {
    const dueMonth = latestDuePeriod(selectedMember?.join_date);
    const tenureMonths = Number(selectedMember?.tenure_months) || 1;

    // 1. Find all paid fee periods to determine the furthest month covered
    const paidFees = memberFees.filter(f => (f.paid ?? f.status === 'paid') || Number(f.amount_paid || 0) > 0);
    const paidPeriods = paidFees.map(f => normalizePeriod(f.period_month)).sort();
    const latestPaidPeriod = paidPeriods.length > 0 ? paidPeriods[paidPeriods.length - 1] : null;

    // 2. Filter history fees
    // const historyFees = memberFees.filter((fee) => {
    //   if (shouldHideFromFeeHistory(fee.period_month, memberFees)) return false;
    //   if (shouldOmitUnpaidCycle(fee.period_month, memberFees, { tenure: tenureMonths, dueMonth })) return false;

    //   const normPeriod = normalizePeriod(fee.period_month);
    //   const isUnpaid = !fee.paid && fee.status !== 'paid' && Number(fee.amount_paid || 0) === 0;

    //   // RULE A: Don't show future unpaid months that are beyond the current due month
    //   if (isUnpaid && dueMonth && normPeriod > dueMonth) {
    //     return false;
    //   }

    //   // RULE B: If the member has paid for cycles/advance, don't show unpaid fees for periods already covered or beyond
    //   if (isUnpaid && latestPaidPeriod && normPeriod <= latestPaidPeriod) {
    //     return false;
    //   }

    //   // RULE C: If member has multi-month tenure from join date, omit unpaid fees beyond current plan end
    //   if (selectedMember?.join_date) {
    //     const [y, m] = selectedMember.join_date.split('-').map(Number);
    //     if (y && m) {
    //       // If paid count is greater than tenure, use paid count to extend plan window
    //       const effectiveTenure = Math.max(tenureMonths, paidFees.length);
    //       const planEnd = new Date(y, m - 1 + effectiveTenure - 1, 1);
    //       const planEndKey = `${planEnd.getFullYear()}-${String(planEnd.getMonth() + 1).padStart(2, '0')}-01`;
          
    //       if (isUnpaid && normPeriod > planEndKey && normPeriod > dueMonth) {
    //         return false;
    //       }
    //     }
    //   }

    //   return true;
    // });

    const historyFees = memberFees.filter((fee) => {
      if (shouldHideFromFeeHistory(fee.period_month, memberFees, dueMonth)) return false;
      if (shouldOmitUnpaidCycle(fee.period_month, memberFees, { tenure: tenureMonths, dueMonth })) return false;
    
      const normPeriod = normalizePeriod(fee.period_month);
      const feeAmount = Number(fee.amount) || 0;
      const feePaid = Number(fee.amount_paid) || 0;
      const isFullyPaid = fee.paid || fee.status === 'paid' || (feeAmount > 0 && feePaid >= feeAmount);
    
      // If this month is fully paid, always show it
      if (isFullyPaid) return true;
    
      // If the period is in the FUTURE (beyond current dueMonth) and not fully paid:
      if (dueMonth && normPeriod > dueMonth) {
        // If it only has negligible rounding spillover (less than 10% paid), hide it
        const pct = feeAmount > 0 ? (feePaid / feeAmount) * 100 : 0;
        if (pct < 10) return false;
      }
    
      return true;
    });

    return (
      <>
        {/* Fee History Summary */}
        {selectedMember && (
          <div className="mb-4 p-3 rounded-lg bg-muted/40 border border-border">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2 shrink-0">
                <Receipt className="h-4 w-4 text-primary" />
                <span className="font-semibold">Fee History</span>
              </div>
              {(() => {
                const unpaid = historyFees.filter(f => isUnpaidFee(f));
                const totalUnpaid = unpaid.reduce((s, f) => s + Math.max(0, (Number(f.amount) || 0) - (Number(f.amount_paid) || 0)), 0);
                return unpaid.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="destructive" className="text-xs">
                      {unpaid.length} unpaid month{unpaid.length > 1 ? 's' : ''} — {formatCurrency(totalUnpaid)} due
                    </Badge>
                    <Button size="sm" className="h-7 text-xs" onClick={() => { setDetailOpen(false); openPayModal(selectedMember); }}>
                      <Wallet className="h-3 w-3 mr-1" /> Collect
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs border-primary/40 text-primary hover:bg-primary/10" onClick={() => { setDetailOpen(false); openAdvancePayModal(selectedMember); }}>
                      <CalendarPlus className="h-3 w-3 mr-1" /> Pay in Advance
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="success" className="text-xs">All paid ✓</Badge>
                    <Button size="sm" variant="outline" className="h-7 text-xs border-primary/40 text-primary hover:bg-primary/10" onClick={() => { setDetailOpen(false); openAdvancePayModal(selectedMember); }}>
                      <CalendarPlus className="h-3 w-3 mr-1" /> Pay in Advance
                    </Button>
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        <div className="rounded-md border border-border overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className="text-left p-3 font-medium text-muted-foreground">Period</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Amount</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Paid</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Discount</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Status</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Paid At</th>
                <th className="text-left p-3 font-medium text-muted-foreground">Method</th>
                {isAdmin && <th className="text-right p-3 font-medium text-muted-foreground">Update</th>}
              </tr>
            </thead>
            <tbody>
              {loadingFees || generateMemberFees.isPending ? (
                <tr><td colSpan={isAdmin ? 8 : 7} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" /></td></tr>
              ) : historyFees.length === 0 ? (
                <tr><td colSpan={isAdmin ? 8 : 7} className="text-center py-8 text-muted-foreground">No fee records found</td></tr>
              ) : historyFees.map(fee => {
                const isPaid = fee.paid ?? (fee.status === 'paid');
                const feeAmount = Number(fee.amount) || 0;
                const feePaid = Number(fee.amount_paid) || 0;
                const feeDiscount = Number(fee.discount) || 0;
                const effectiveDue = Math.max(0, feeAmount - feeDiscount);
                const remaining = Math.max(0, effectiveDue - feePaid);
                const pctPaid = effectiveDue > 0 ? Math.min(100, Math.round((feePaid / effectiveDue) * 100)) : (feeAmount === 0 ? 100 : 0);
                const isPartial = feePaid > 0 && !isPaid;

                return (
                  <tr key={fee.id} className="border-b border-border/50 last:border-0">
                    <td className="p-3 font-medium whitespace-nowrap">{formatPeriodMonth(fee.period_month, selectedMember?.join_date)}</td>
                    <td className="p-3">{formatCurrency(feeAmount)}</td>
                    <td className="p-3">
                      <span className={isPaid ? 'text-green-600 font-semibold' : isPartial ? 'text-amber-600 font-semibold' : 'text-muted-foreground'}>
                        {formatCurrency(feePaid)}
                      </span>
                    </td>
                    <td className="p-3 text-muted-foreground">
                      {feeDiscount > 0 ? formatCurrency(feeDiscount) : '—'}
                    </td>
                    <td className="p-3">
                      {isPaid ? (
                        <Badge variant="success" className="text-xs">PAID</Badge>
                      ) : isPartial ? (
                        <Badge variant="outline" className="border-amber-500 text-amber-600 bg-amber-500/10 text-xs font-bold">
                          {pctPaid}% ({formatCurrency(remaining)} due)
                        </Badge>
                      ) : (
                        <Badge variant="destructive" className="text-xs">UNPAID</Badge>
                      )}
                    </td>
                    <td className="p-3 text-muted-foreground text-xs">{fee.paid_at ? formatDateTime(fee.paid_at) : '—'}</td>
                    <td className="p-3 text-muted-foreground text-xs capitalize">{fee.payment_method || '—'}</td>
                    {isAdmin && (
                      <td className="p-3 text-right">
                        <UpdateRecordedPaymentButton
                          record={{
                            id: fee.id,
                            amount: feeAmount,
                            amount_paid: feePaid,
                            discount: feeDiscount,
                          }}
                          title={`${selectedMember?.full_name || 'Member'} · ${formatPeriodMonth(fee.period_month, selectedMember?.join_date)}`}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </>
    );
  })()}
</TabsContent>

            <TabsContent value="attendance" className="pt-4 space-y-4">
              {loadingAttendance ? (
                <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                  <Loader2 className="h-8 w-8 animate-spin mb-2 text-primary" />
                  <p className="text-xs">Loading attendance history...</p>
                </div>
              ) : (
                <>
                  {/* Summary Metric Cards */}
                  {(() => {
                    const now = new Date();
                    const currentMonth = now.getMonth();
                    const currentYear = now.getFullYear();
                    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

                    const totalDays = memberAttendance.length;
                    const thisMonthCount = memberAttendance.filter((a: any) => {
                      const d = new Date(a.check_in);
                      return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
                    }).length;
                    const last30DaysCount = memberAttendance.filter((a: any) => {
                      return new Date(a.check_in) >= thirtyDaysAgo;
                    }).length;
                    const lastVisit = memberAttendance[0]?.check_in;

                    return (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="bg-muted/40 p-3 rounded-lg border border-border/60">
                          <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
                            <CalendarDays className="h-3.5 w-3.5 text-primary" /> Total Visits
                          </div>
                          <div className="text-xl font-bold font-mono mt-1 text-foreground">
                            {totalDays} <span className="text-xs font-normal text-muted-foreground">days</span>
                          </div>
                        </div>

                        <div className="bg-muted/40 p-3 rounded-lg border border-border/60">
                          <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> This Month
                          </div>
                          <div className="text-xl font-bold font-mono mt-1 text-emerald-400">
                            {thisMonthCount} <span className="text-xs font-normal text-muted-foreground">days</span>
                          </div>
                        </div>

                        <div className="bg-muted/40 p-3 rounded-lg border border-border/60">
                          <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
                            <Clock className="h-3.5 w-3.5 text-blue-400" /> Last 30 Days
                          </div>
                          <div className="text-xl font-bold font-mono mt-1 text-blue-400">
                            {last30DaysCount} <span className="text-xs font-normal text-muted-foreground">days</span>
                          </div>
                        </div>

                        <div className="bg-muted/40 p-3 rounded-lg border border-border/60">
                          <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
                            <Fingerprint className="h-3.5 w-3.5 text-violet-400" /> Last Seen
                          </div>
                          <div className="text-xs font-semibold font-mono mt-1.5 text-foreground truncate">
                            {lastVisit
                              ? new Date(lastVisit).toLocaleDateString('en-PK', {
                                  day: 'numeric',
                                  month: 'short',
                                  timeZone: 'Asia/Karachi',
                                }) +
                                ' ' +
                                new Date(lastVisit).toLocaleTimeString('en-PK', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: true,
                                  timeZone: 'Asia/Karachi',
                                })
                              : 'Never'}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Attendance Log Table */}
                  {memberAttendance.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-muted-foreground border border-dashed rounded-lg">
                      <CalendarDays className="h-10 w-10 mb-3 opacity-20" />
                      <p className="text-sm font-medium">No attendance records found</p>
                      <p className="text-xs text-muted-foreground mt-0.5">This member has not checked in yet.</p>
                    </div>
                  ) : (
                    <div className="border border-border/60 rounded-lg overflow-hidden max-h-72 overflow-y-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-muted/60 sticky top-0 border-b border-border/60">
                          <tr>
                            <th className="text-left p-2.5 font-semibold text-muted-foreground">Date &amp; Day</th>
                            <th className="text-left p-2.5 font-semibold text-muted-foreground">Check In</th>
                            <th className="text-left p-2.5 font-semibold text-muted-foreground">Method</th>
                            <th className="text-left p-2.5 font-semibold text-muted-foreground">Marked By</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/40">
                          {memberAttendance.map((rec: any) => {
                            const checkInDate = new Date(rec.check_in);
                            const dayName = checkInDate.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Asia/Karachi' });
                            const formattedDate = checkInDate.toLocaleDateString('en-PK', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                              timeZone: 'Asia/Karachi',
                            });
                            const formattedTime = checkInDate.toLocaleTimeString('en-PK', {
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true,
                              timeZone: 'Asia/Karachi',
                            });

                            return (
                              <tr key={rec.id} className="hover:bg-muted/20 transition-colors">
                                <td className="p-2.5 font-medium">
                                  <span className="font-mono text-foreground">{formattedDate}</span>
                                  <span className="text-[11px] text-muted-foreground ml-1.5">({dayName})</span>
                                </td>
                                <td className="p-2.5 font-mono font-semibold text-primary">
                                  {formattedTime}
                                </td>
                                <td className="p-2.5">
                                  {rec.source === 'biometric' ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-400 bg-violet-500/10 border border-violet-500/20 px-2 py-0.5 rounded-full">
                                      <Fingerprint className="h-3 w-3" /> Biometric
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground bg-accent px-2 py-0.5 rounded-full border border-border/40">
                                      ✍️ Manual
                                    </span>
                                  )}
                                </td>
                                <td className="p-2.5 text-muted-foreground text-[11px]">
                                  {rec.source === 'biometric'
                                    ? 'Fingerprint Machine'
                                    : rec.profiles?.full_name || 'Staff'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* Payment Collection Modal */}
      <Dialog open={payModalOpen} onOpenChange={(open) => { setPayModalOpen(open); if (!open) { setPayModalMember(null); setPayModalIsAdvance(false); setPayModalAdvanceMonths(0); setPayPlanMonths(1); setPayIncludeTraining(false); setPayTrainingAmount('0'); setPayPlanTouched(false); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between pr-6">
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-primary" />
                {payModalIsAdvance ? 'Pay Advance Fee' : 'Collect Payment'}
              </DialogTitle>
              {payModalMember?.member_number && (
                <Badge variant="outline" className="font-mono text-xs border-primary/40 text-primary bg-primary/10 font-bold px-2 py-0.5">
                  ID: #{payModalMember.member_number}
                </Badge>
              )}
            </div>
          </DialogHeader>

          {payModalMember && (
            <div className="space-y-5 pt-2">
              {/* Advance Mode Notice */}
              {payModalIsAdvance && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 text-xs font-medium">
                  <Zap className="h-4 w-4 shrink-0 text-blue-500" />
                  <span>Paying advance fee for upcoming billing cycle(s).</span>
                </div>
              )}

              {/* Member Info */}
              <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/40 border border-border">
                {(() => {
                  const payPhoto = normalizeImageSrc(payModalMember.photo_url);
                  return payPhoto ? (
                    <button
                      type="button"
                      onClick={() =>
                        openFullPhoto(
                          payPhoto,
                          payModalMember.full_name,
                          `Member #${payModalMember.member_number || 'N/A'}`
                        )
                      }
                      className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                      title="Click to view full size photo"
                    >
                      <img src={payPhoto} alt={payModalMember.full_name} className="h-11 w-11 rounded-full object-cover border border-border group-hover:scale-110 transition-transform" loading="lazy" />
                      <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                        <ZoomIn className="h-3.5 w-3.5 text-white" />
                      </div>
                    </button>
                  ) : (
                    <div className="h-11 w-11 rounded-full bg-primary/20 grid place-items-center text-sm font-semibold text-primary shrink-0">
                      {payModalMember.full_name.slice(0, 1).toUpperCase()}
                    </div>
                  );
                })()}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-base text-foreground">{payModalMember.full_name}</span>
                    <Badge variant="outline" className="font-mono text-xs border-primary/30 text-primary bg-primary/10 font-semibold px-1.5 py-0.5">
                      #{payModalMember.member_number || 'N/A'}
                    </Badge>
                  </div>
                  <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5 flex-wrap">
                    {payModalMember.phone && <span>{payModalMember.phone}</span>}
                    {payModalMember.join_date && <span>• Joined {formatDate(payModalMember.join_date)}</span>}
                  </div>
                </div>
              </div>

              {/* Plan and training for this payment */}
              <div className="space-y-3 p-3 rounded-lg border border-border bg-muted/30">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-sm font-semibold">Plan for this payment</Label>
                  <span className="text-[11px] text-muted-foreground">
                    Current: {normalizePlanMonths(payModalMember.tenure_months)} month{normalizePlanMonths(payModalMember.tenure_months) > 1 ? 's' : ''}
                    {(Number(payModalMember.training_fees) || 0) > 0 ? ` + training` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {PLAN_MONTH_OPTIONS.map((months) => (
                    <Button
                      key={months}
                      type="button"
                      size="sm"
                      variant={payPlanMonths === months ? 'default' : 'outline'}
                      className="h-9 text-xs font-bold"
                      onClick={() => applyPayPlan(months)}
                    >
                      {months} Month{months > 1 ? 's' : ''}
                    </Button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div>
                    <div className="text-sm font-medium">Personal training</div>
                    <div className="text-[11px] text-muted-foreground">
                      {payIncludeTraining ? 'Training fee is added once on this plan' : 'Training discontinued for this payment'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">{payIncludeTraining ? 'Added' : 'Off'}</span>
                    <Switch
                      checked={payIncludeTraining}
                      onCheckedChange={(checked) => applyTrainingChoice(checked)}
                    />
                  </div>
                </div>
                {payIncludeTraining && (
                  <div className="space-y-1.5">
                    <Label className="text-xs">Training fee (PKR)</Label>
                    <Input
                      type="number"
                      min="0"
                      value={payTrainingAmount}
                      onChange={(e) => applyTrainingChoice(true, e.target.value)}
                      placeholder="e.g. 5000"
                    />
                  </div>
                )}
                <div className="rounded-md bg-background border border-border px-3 py-2 text-xs space-y-1">
                  {payPlanTouched ? (
                    <>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">Gym fee</span>
                        <span className="text-right">
                          {formatCurrency(payQuote?.monthly || 0)} × {payModalCycleCount} month{payModalCycleCount === 1 ? '' : 's'}
                          {' = '}
                          {formatCurrency((payQuote?.monthly || 0) * payModalCycleCount)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Training</span>
                        <span className={payIncludeTraining ? 'font-medium' : 'text-muted-foreground'}>
                          {payIncludeTraining ? `${formatCurrency(payQuote?.training || 0)} once` : 'Discontinued'}
                        </span>
                      </div>
                      <div className="flex justify-between border-t border-border pt-1 font-semibold">
                        <span>New total</span>
                        <span>{formatCurrency(payQuote?.total || 0)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between font-semibold">
                        <span>Total due</span>
                        <span>{formatCurrency(payModalTotalDue)}</span>
                      </div>
                      <p className="text-[11px] text-muted-foreground pt-1">
                        Choose a plan or turn training on or off to recalculate. Gym fee is the monthly rate times the plan, and training is added once.
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Billing Periods Breakdown */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-semibold flex items-center gap-2">
                    <Receipt className="h-4 w-4" />
                    Billing Periods Breakdown
                  </Label>
                  <span className="text-xs text-muted-foreground">
                    {payModalTotalItemsCount} cycle{payModalTotalItemsCount !== 1 ? 's' : ''}
                  </span>
                </div>
                <div className="rounded-md border border-border max-h-48 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/50">
                        <th className="text-left p-2 font-medium text-muted-foreground">Period</th>
                        <th className="text-center p-2 font-medium text-muted-foreground">Type</th>
                        <th className="text-right p-2 font-medium text-muted-foreground">Fee</th>
                        <th className="text-right p-2 font-medium text-muted-foreground">Already Paid</th>
                        <th className="text-right p-2 font-medium text-muted-foreground">Remaining</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payModalTotalItemsCount === 0 ? (
                        <tr><td colSpan={5} className="text-center py-4 text-muted-foreground">No fee cycles selected</td></tr>
                      ) : (
                        <>
                          {(payPlanTouched ? (payQuote?.unpaidPriced || []) : payModalUnpaidFees.map(fr => {
                            const is155 = isMember155Match(payModalMember);
                            const recurringRate = is155 ? 4000 : ((Number(payModalMember?.monthly_fee) || 0) + (Number(payModalMember?.training_fees) || 0));
                            let amt = Number(fr.amount) || 0;
                            if (!fr.paid && Number(fr.amount_paid || 0) === 0 && recurringRate > 0) {
                              if (is155) amt = 4000;
                              else if (amt > recurringRate) amt = recurringRate;
                            }
                            const paid = Number(fr.amount_paid) || 0;
                            const baseRemaining = Math.max(0, amt - paid);
                            const adj = cycleAdjustments[fr.period_month] || cycleAdjustments[fr.id];
                            let pricedRemaining = baseRemaining;
                            if (adj?.mode === 'waived') pricedRemaining = 0;
                            else if (adj?.mode === 'daily') {
                              const days = Math.max(0, Number(adj.days) || 0);
                              const rate = Math.max(0, Number(adj.rate) || 300);
                              pricedRemaining = Math.max(0, Math.min(baseRemaining, days * rate - paid));
                            }
                            return { ...fr, pricedAmount: amt, pricedPaid: paid, pricedRemaining, adjustmentMode: adj?.mode };
                          })).map(fr => {
                            const adj = cycleAdjustments[fr.period_month] || cycleAdjustments[fr.id];
                            const isWaived = (fr as any).adjustmentMode === 'waived' || adj?.mode === 'waived';
                            const isDaily = (fr as any).adjustmentMode === 'daily' || adj?.mode === 'daily';
                            return (
                              <tr key={fr.id} className="border-b border-border/50 last:border-0">
                                <td className="p-2 font-medium whitespace-nowrap">{formatPeriodMonth(fr.period_month, payModalMember?.join_date)}</td>
                                <td className="p-2 text-center">
                                  <Badge variant="destructive" className="text-[10px] px-1.5 py-0">Due</Badge>
                                </td>
                                <td className="p-2 text-right">{formatCurrency(fr.pricedAmount)}</td>
                                <td className="p-2 text-right text-green-600">{fr.pricedPaid > 0 ? formatCurrency(fr.pricedPaid) : '—'}</td>
                                <td className="p-2 text-right font-semibold">
                                  {isWaived ? (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                      PKR 0 <span className="text-[10px] text-muted-foreground font-normal">(Waived)</span>
                                    </span>
                                  ) : isDaily ? (
                                    <span className="text-blue-600 dark:text-blue-400 font-bold">
                                      {formatCurrency(fr.pricedRemaining)} <span className="text-[10px] text-muted-foreground font-normal">(Adjusted)</span>
                                    </span>
                                  ) : (
                                    <span className="text-red-500 font-semibold">{formatCurrency(fr.pricedRemaining)}</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          {(payPlanTouched ? (payQuote?.advancePriced || []) : payModalAdvancePeriods).map(adv => (
                            <tr key={adv.period_month} className="border-b border-border/50 last:border-0 bg-primary/5">
                              <td className="p-2 font-medium whitespace-nowrap text-primary">{adv.formattedRange}</td>
                              <td className="p-2 text-center">
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-primary/40 text-primary bg-primary/10 font-bold">
                                  Advance
                                </Badge>
                              </td>
                              <td className="p-2 text-right">{formatCurrency(adv.amount)}</td>
                              <td className="p-2 text-right text-muted-foreground">—</td>
                              <td className="p-2 text-right font-semibold text-primary">{formatCurrency(adv.amount)}</td>
                            </tr>
                          ))}
                        </>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Admin Attendance & Fee Adjustments (Only Admin) */}
              {isAdmin && payModalUnpaidFees.length > 0 && (
                <div className="space-y-2.5 p-3 rounded-lg border border-primary/20 bg-primary/5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-bold text-foreground flex items-center gap-1.5 uppercase tracking-wide">
                      <Fingerprint className="h-4 w-4 text-primary" />
                      Attendance Check & Absence Discount
                    </Label>
                    {loadingPayModalAttendance && (
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin text-primary" />
                        Checking attendance...
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-muted-foreground">
                    Admin-only control: Check attendance to waive unpaid months if the member did not attend, or charge PKR 300/day for attended days and adjust the rest towards next months.
                  </p>

                  <div className="space-y-2">
                    {payModalUnpaidFees.map((fr) => {
                      const att = calculateCycleAttendance(payModalAttendance, fr.period_month, payModalMember?.join_date);
                      const adj = cycleAdjustments[fr.period_month] || { mode: 'none', days: att.count, rate: 300 };
                      const is155 = isMember155Match(payModalMember);
                      const recurringRate = is155 ? 4000 : ((Number(payModalMember?.monthly_fee) || 0) + (Number(payModalMember?.training_fees) || 0));
                      let baseAmt = Number(fr.amount) || 0;
                      if (!fr.paid && Number(fr.amount_paid || 0) === 0 && recurringRate > 0) {
                        if (is155) baseAmt = 4000;
                        else if (baseAmt > recurringRate) baseAmt = recurringRate;
                      }
                      const alreadyPaid = Number(fr.amount_paid) || 0;
                      const normalDue = Math.max(0, baseAmt - alreadyPaid);

                      return (
                        <div key={fr.id || fr.period_month} className="p-2.5 rounded-md border border-border bg-background space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-semibold text-foreground">
                              {formatPeriodMonth(fr.period_month, payModalMember?.join_date)}
                            </span>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {att.count === 0 ? (
                                <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 gap-1 font-semibold">
                                  <AlertCircle className="h-3 w-3 text-amber-600" />
                                  0 days attended (Absent whole month)
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30 gap-1 font-semibold"
                                  title={att.formattedDates.join(', ')}
                                >
                                  <CalendarCheck className="h-3 w-3 text-blue-600" />
                                  {att.count} day{att.count > 1 ? 's' : ''} attended {att.formattedDates.length > 0 ? `(${att.formattedDates.slice(0, 3).join(', ')}${att.formattedDates.length > 3 ? '...' : ''})` : ''}
                                </Badge>
                              )}
                              <span className="text-muted-foreground font-medium">
                                Regular Due: {formatCurrency(normalDue)}
                              </span>
                            </div>
                          </div>

                          <div className="pt-1.5 border-t border-border/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                            <div className="flex items-center gap-3.5 flex-wrap">
                              {/* Give him discount checkbox */}
                              <label className="flex items-center gap-1.5 cursor-pointer font-medium select-none">
                                <input
                                  type="checkbox"
                                  checked={adj.mode === 'waived'}
                                  onChange={(e) => {
                                    const next = { ...cycleAdjustments };
                                    if (e.target.checked) {
                                      next[fr.period_month] = { mode: 'waived', days: att.count, rate: 300 };
                                    } else {
                                      delete next[fr.period_month];
                                    }
                                    setCycleAdjustments(next);
                                    setPayPlanTouched(true);
                                    fillReceivedFor(payModalMember, payPlanMonths, payIncludeTraining, payTrainingAmount, payModalAdvanceMonths, next);
                                  }}
                                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                                />
                                <span className={adj.mode === 'waived' ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-foreground'}>
                                  Give him discount
                                </span>
                                <span className="text-[10px] text-muted-foreground">
                                  (removes month from total due)
                                </span>
                              </label>

                              {/* Charge 300/day option */}
                              <label className="flex items-center gap-1.5 cursor-pointer font-medium select-none">
                                <input
                                  type="checkbox"
                                  checked={adj.mode === 'daily'}
                                  onChange={(e) => {
                                    const next = { ...cycleAdjustments };
                                    if (e.target.checked) {
                                      next[fr.period_month] = {
                                        mode: 'daily',
                                        days: att.count > 0 ? att.count : 1,
                                        rate: 300,
                                      };
                                    } else {
                                      delete next[fr.period_month];
                                    }
                                    setCycleAdjustments(next);
                                    setPayPlanTouched(true);
                                    fillReceivedFor(payModalMember, payPlanMonths, payIncludeTraining, payTrainingAmount, payModalAdvanceMonths, next);
                                  }}
                                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                                />
                                <span className={adj.mode === 'daily' ? 'text-blue-600 dark:text-blue-400 font-bold' : 'text-foreground'}>
                                  Charge 300/day
                                </span>
                              </label>
                            </div>

                            {/* Details for waived or daily */}
                            {adj.mode === 'waived' && (
                              <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                                <Check className="h-3.5 w-3.5" />
                                Month waived — {formatCurrency(normalDue)} removed from total due
                              </div>
                            )}

                            {adj.mode === 'daily' && (
                              <div className="flex items-center gap-2 bg-blue-500/10 p-1.5 rounded border border-blue-500/20 flex-wrap">
                                <div className="flex items-center gap-1">
                                  <span className="text-[11px] text-muted-foreground">Days:</span>
                                  <Input
                                    type="number"
                                    min="1"
                                    max="31"
                                    value={adj.days}
                                    onChange={(e) => {
                                      const days = Math.max(0, Number(e.target.value) || 0);
                                      const next = {
                                        ...cycleAdjustments,
                                        [fr.period_month]: { ...adj, days },
                                      };
                                      setCycleAdjustments(next);
                                      setPayPlanTouched(true);
                                      fillReceivedFor(payModalMember, payPlanMonths, payIncludeTraining, payTrainingAmount, payModalAdvanceMonths, next);
                                    }}
                                    className="h-6 w-14 text-center text-xs p-1 font-bold"
                                  />
                                </div>
                                <span className="text-[11px] font-medium text-muted-foreground">× PKR 300 =</span>
                                <span className="text-xs font-bold text-blue-600 dark:text-blue-400">
                                  {formatCurrency(adj.days * 300)}
                                </span>
                                <span className="text-[10px] text-muted-foreground">
                                  (Remaining {formatCurrency(Math.max(0, normalDue - (adj.days * 300)))} adjusted next months)
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Advance Months Selector Controls */}
              <div className="flex items-center justify-between p-3 rounded-lg bg-muted/40 border border-border">
                <div className="flex items-center gap-2.5">
                  <CalendarPlus className="h-4 w-4 text-primary" />
                  <div>
                    <div className="text-xs font-semibold text-foreground">Pay in Advance</div>
                    <div className="text-[11px] text-muted-foreground">Add upcoming monthly billing cycle(s)</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {PLAN_MONTH_OPTIONS.map(n => (
                    <Button
                      key={n}
                      type="button"
                      size="sm"
                      variant={payPlanMonths === n ? 'default' : 'outline'}
                      className="h-7 px-2.5 text-xs font-bold"
                      onClick={() => applyPayPlan(n)}
                    >
                      {n}M
                    </Button>
                  ))}
                  <div className="w-px h-5 bg-border mx-1" />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 w-7 p-0"
                    disabled={payModalAdvanceMonths <= (payModalIsAdvance ? 1 : 0)}
                    onClick={() => applyAdvanceMonths(payModalAdvanceMonths - 1)}
                  >
                    -
                  </Button>
                  <span className="text-xs font-bold font-mono px-2 min-w-[3.5rem] text-center">
                    {payModalAdvanceMonths} {payModalAdvanceMonths === 1 ? 'month' : 'months'}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 w-7 p-0"
                    disabled={payModalAdvanceMonths >= 12}
                    onClick={() => applyAdvanceMonths(payModalAdvanceMonths + 1)}
                  >
                    +
                  </Button>
                </div>
              </div>

              {/* Next Fee Due Date Banner */}
              {computedNextDueDateAfterPayment && (
                <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs">
                  <span className="text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 font-medium">
                    <CalendarCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                    Next Fee Due Date after payment:
                  </span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-300 text-sm">
                    {computedNextDueDateAfterPayment}
                  </span>
                </div>
              )}

              {/* Total Due */}
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-red-600">Total Payable</span>
                  <span className="text-xl font-bold text-red-600">{formatCurrency(payModalTotalDue)}</span>
                </div>
                <div className="text-xs text-red-500/70 mt-1">
                  {payModalTotalItemsCount} cycle{payModalTotalItemsCount !== 1 ? 's' : ''} ({payModalUnpaidFees.length} due, {payModalAdvancePeriods.length} advance)
                </div>
              </div>

              {/* Payment Received On Date */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium flex items-center gap-1.5">
                    <CalendarDays className="h-4 w-4 text-primary" />
                    Payment Received On
                  </Label>
                  <span className="text-[11px] text-muted-foreground">
                    Joined: {formatDate(payModalMember.join_date)}
                  </span>
                </div>
                <Input 
                  type="date" 
                  value={payDate} 
                  onChange={(e) => setPayDate(e.target.value)} 
                />
                <p className="text-[11px] text-muted-foreground">
                  ℹ️ Payment recorded on {formatDate(payDate)}. Billing cycle due date will be {computedNextDueDateAfterPayment || 'as calculated'}.
                </p>
              </div>

              {/* Discount Field */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Discount (PKR)</Label>
                <Input 
                  type="number" 
                  value={payDiscount} 
                  onChange={(e) => setPayDiscount(e.target.value)} 
                  placeholder="0"
                  min="0"
                />
              </div>

              {/* Amount Received Field */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Amount Received (PKR)</Label>
                <Input 
                  type="number" 
                  value={payAmountReceived} 
                  onChange={(e) => setPayAmountReceived(e.target.value)} 
                  placeholder={String(Math.max(0, payModalTotalDue - payModalDiscountNum))}
                  min="0"
                />
              </div>

              {/* Payment Method */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Payment Method</Label>
                <Select value={payMethod} onValueChange={setPayMethod}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map(pm => (
                      <SelectItem key={pm.value} value={pm.value}>{pm.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Calculation Summary */}
              <div className="bg-muted/40 border border-border rounded-lg p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Total Due</span>
                  <span className="font-medium">{formatCurrency(payModalTotalDue)}</span>
                </div>
                {payModalDiscountNum > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Discount</span>
                    <span className="font-medium text-green-600">- {formatCurrency(payModalDiscountNum)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Amount Received</span>
                  <span className="font-medium text-green-600">- {formatCurrency(payModalReceivedNum)}</span>
                </div>
                <div className="border-t border-border pt-2 mt-2">
                  <div className="flex justify-between">
                    <span className="font-semibold text-sm">Remaining Balance</span>
                    <span className={`text-lg font-bold ${payModalNetRemaining > 0 ? 'text-red-500' : 'text-green-500'}`}>
                      {payModalNetRemaining > 0 ? formatCurrency(payModalNetRemaining) : 'PKR 0 ✓'}
                    </span>
                  </div>
                  {payModalNetRemaining > 0 && (
                    <p className="text-[11px] text-amber-600 mt-1">
                      ⚠️ This amount will remain as partial payment. The member will still show as partially paid.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="mt-2 gap-2">
            <Button type="button" variant="outline" onClick={() => { setPayModalOpen(false); setPayModalMember(null); setPayModalIsAdvance(false); setPayModalAdvanceMonths(0); setPayPlanMonths(1); setPayIncludeTraining(false); setPayTrainingAmount('0'); setPayPlanTouched(false); }}>
              Cancel
            </Button>
            <Button 
              type="button" 
              onClick={handlePaySubmit}
              disabled={bulkPayMutation.isPending || payModalTotalItemsCount === 0}
              className="bg-primary"
            >
              {bulkPayMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              <Wallet className="h-4 w-4 mr-2" />
              Confirm Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Announcements Dialog */}
      <Dialog open={announcementOpen} onOpenChange={setAnnouncementOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader className="pb-2 border-b border-border">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                <Megaphone className="h-5 w-5 text-green-600" />
                Send Announcement via WhatsApp
              </DialogTitle>

              {/* Sender Phone Bar */}
              {/* <div className="flex items-center gap-2 bg-muted/60 px-3 py-1.5 rounded-lg border border-border text-xs">
                <PhoneCall className="h-3.5 w-3.5 text-green-600" />
                <span className="text-muted-foreground font-medium">Sender:</span>
                {isEditingSender ? (
                  <div className="flex items-center gap-1">
                    <Input
                      value={tempSenderPhone}
                      onChange={(e) => setTempSenderPhone(e.target.value)}
                      className="h-6 w-32 text-xs font-mono px-1 py-0"
                    />
                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={handleSaveSenderPhone}>
                      <Save className="h-3.5 w-3.5 text-green-600" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="font-mono font-semibold text-foreground">{senderPhone}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                      onClick={() => { setTempSenderPhone(senderPhone); setIsEditingSender(true); }}
                      title="Edit sender phone number"
                    >
                      <Edit3 className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div> */}
            </div>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            {/* Announcement Message Field & Save for Later */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="announcement-message" className="font-semibold text-sm">
                  Announcement Message *
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!announcementMessage.trim()) {
                      toast.error('Please write a message before saving it as a template');
                      return;
                    }
                    setSaveTemplateDialogOpen(true);
                  }}
                  className="h-7 text-xs gap-1 text-primary hover:text-primary border-primary/30 bg-primary/5 hover:bg-primary/10"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  Save Message for Later
                </Button>
              </div>

              <textarea
                id="announcement-message"
                rows={4}
                value={announcementMessage}
                onChange={(e) => setAnnouncementMessage(e.target.value)}
                placeholder="Type your message here (e.g. Gym timing updates, special offers, fee reminders)..."
                className="w-full rounded-md border border-input bg-background p-3 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />

              {/* Saved Message Templates Buttons */}
              {templates.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                    <Bookmark className="h-3 w-3 text-primary" /> Saved Message Templates:
                  </span>
                  <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto p-1">
                    {templates.map((tpl) => (
                      <div
                        key={tpl.id}
                        onClick={() => {
                          setAnnouncementMessage(tpl.message);
                          toast.success(`Loaded "${tpl.title}" into message field`);
                        }}
                        className="group inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20 transition-all cursor-pointer shadow-sm hover:shadow"
                        title={tpl.message}
                      >
                        <MessageSquare className="h-3 w-3 text-primary" />
                        <span>{tpl.title}</span>
                        <button
                          type="button"
                          onClick={(e) => handleDeleteTemplate(tpl.id, tpl.title, e)}
                          className="ml-1 text-muted-foreground hover:text-red-500 opacity-60 group-hover:opacity-100 transition-opacity p-0.5"
                          title="Delete template"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Bulk Broadcast Queue Section */}
            {bulkMode && validSelectedMembers.length > 0 ? (
              <div className="border border-green-500/40 bg-green-50/30 dark:bg-green-950/20 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-green-600 text-white font-mono text-xs">
                      Bulk WhatsApp Queue
                    </Badge>
                    <span className="text-xs text-muted-foreground font-medium">
                      Member {bulkCurrentIndex + 1} of {validSelectedMembers.length}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setBulkMode(false)}
                    className="h-7 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Exit Bulk Queue
                  </Button>
                </div>

                {/* Progress Bar */}
                <div className="w-full bg-muted rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-green-600 h-2 transition-all duration-300 rounded-full"
                    style={{
                      width: `${Math.round(((bulkCurrentIndex + (sentMemberIds.includes(validSelectedMembers[bulkCurrentIndex]?.id) ? 1 : 0)) / validSelectedMembers.length) * 100)}%`,
                    }}
                  />
                </div>

                {/* Current Recipient Details Card */}
                {validSelectedMembers[bulkCurrentIndex] && (
                  <div className="flex items-center justify-between p-3 bg-background border border-border rounded-md shadow-sm">
                    <div className="flex items-center gap-3">
                      {(() => {
                        const bulkPhoto = normalizeImageSrc(validSelectedMembers[bulkCurrentIndex].photo_url);
                        return bulkPhoto ? (
                          <button
                            type="button"
                            onClick={() =>
                              openFullPhoto(
                                bulkPhoto,
                                validSelectedMembers[bulkCurrentIndex].full_name,
                                `Member #${validSelectedMembers[bulkCurrentIndex].member_number || 'N/A'}`
                              )
                            }
                            className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                            title="Click to view full size photo"
                          >
                            <img
                              src={bulkPhoto}
                              alt={validSelectedMembers[bulkCurrentIndex].full_name}
                              className="h-10 w-10 rounded-full object-cover border border-border group-hover:scale-110 transition-transform"
                              loading="lazy"
                            />
                            <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                              <ZoomIn className="h-3.5 w-3.5 text-white" />
                            </div>
                          </button>
                        ) : (
                          <div className="h-10 w-10 rounded-full bg-green-600/20 grid place-items-center font-bold text-green-700 dark:text-green-400 shrink-0">
                            {validSelectedMembers[bulkCurrentIndex].full_name.slice(0, 1).toUpperCase()}
                          </div>
                        );
                      })()}
                      <div>
                        <div className="font-semibold text-sm flex items-center gap-2">
                          {validSelectedMembers[bulkCurrentIndex].full_name}
                          {sentMemberIds.includes(validSelectedMembers[bulkCurrentIndex].id) && (
                            <Badge variant="outline" className="text-[10px] text-green-600 border-green-600 bg-green-50 dark:bg-green-950/40">
                              <CheckCircle2 className="h-3 w-3 mr-1" /> Sent
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground font-mono">
                          #{validSelectedMembers[bulkCurrentIndex].member_number || 'N/A'} • {validSelectedMembers[bulkCurrentIndex].phone}
                        </div>
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      className="bg-green-600 hover:bg-green-700 text-white font-medium gap-1.5"
                      onClick={handleBulkSendNext}
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send & Next ({bulkCurrentIndex + 1}/{validSelectedMembers.length})
                    </Button>
                  </div>
                )}

                {/* Queue Control Buttons */}
                <div className="flex items-center justify-between text-xs pt-1">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={bulkCurrentIndex === 0}
                      onClick={() => setBulkCurrentIndex((prev) => Math.max(0, prev - 1))}
                      className="h-7 text-xs"
                    >
                      Previous
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={bulkCurrentIndex >= validSelectedMembers.length - 1}
                      onClick={() => setBulkCurrentIndex((prev) => Math.min(validSelectedMembers.length - 1, prev + 1))}
                      className="h-7 text-xs"
                    >
                      <SkipForward className="h-3 w-3 mr-1" /> Skip
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSentMemberIds([]);
                      setBulkCurrentIndex(0);
                      toast.info('Bulk broadcast progress reset');
                    }}
                    className="h-7 text-xs text-muted-foreground"
                  >
                    <RotateCcw className="h-3 w-3 mr-1" /> Reset Progress
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Member Selection Section */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <Label className="font-semibold">Select Recipient Members</Label>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono">
                    {selectedAnnounceMemberIds.length} / {members.length} Selected
                  </Badge>
                  {validSelectedMembers.length > 1 && !bulkMode && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setBulkMode(true);
                        setBulkCurrentIndex(0);
                      }}
                      className="h-6 text-[11px] text-green-600 border-green-600/40 hover:bg-green-50 dark:hover:bg-green-950/40 px-2"
                    >
                      Start Bulk Queue
                    </Button>
                  )}
                </div>
              </div>

              {/* Internal Search & Select All Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    placeholder="Filter list by name, phone or member #..."
                    value={announcementSearch}
                    onChange={(e) => setAnnouncementSearch(e.target.value)}
                    className="pl-9 h-9 text-xs"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const filteredList = members.filter((m) => {
                      const q = announcementSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        m.full_name.toLowerCase().includes(q) ||
                        (m.phone || '').includes(q) ||
                        (m.member_number || '').includes(q)
                      );
                    });
                    const filteredIds = filteredList.map((m) => m.id);
                    const isAllFilteredSelected = filteredIds.every((id) => selectedAnnounceMemberIds.includes(id));
                    if (isAllFilteredSelected) {
                      setSelectedAnnounceMemberIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
                    } else {
                      setSelectedAnnounceMemberIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
                    }
                  }}
                  className="h-9 text-xs whitespace-nowrap"
                >
                  {members
                    .filter((m) => {
                      const q = announcementSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        m.full_name.toLowerCase().includes(q) ||
                        (m.phone || '').includes(q) ||
                        (m.member_number || '').includes(q)
                      );
                    })
                    .every((m) => selectedAnnounceMemberIds.includes(m.id)) ? 'Deselect All' : 'Select All'}
                </Button>
              </div>

              {/* Members Checklist Box */}
              <div className="border border-border rounded-md divide-y divide-border/60 max-h-60 overflow-y-auto bg-muted/20">
                {members
                  .filter((m) => {
                    const q = announcementSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      m.full_name.toLowerCase().includes(q) ||
                      (m.phone || '').includes(q) ||
                      (m.member_number || '').includes(q)
                    );
                  })
                  .map((m) => {
                    const isSelected = selectedAnnounceMemberIds.includes(m.id);
                    const formattedPhone = formatPhoneForWA(m.phone);
                    const isSent = sentMemberIds.includes(m.id);
                    return (
                      <div
                        key={m.id}
                        onClick={() => {
                          setSelectedAnnounceMemberIds((prev) =>
                            prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                          );
                        }}
                        className={`flex items-center justify-between p-3 cursor-pointer hover:bg-accent/40 transition-colors ${
                          isSelected ? 'bg-accent/30' : ''
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}} // handled by parent div click
                            className="h-4 w-4 rounded border-border text-primary focus:ring-primary accent-green-600"
                          />
                          {(() => {
                            const assignPhoto = normalizeImageSrc(m.photo_url);
                            return assignPhoto ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openFullPhoto(assignPhoto, m.full_name, `Member #${m.member_number || 'N/A'}`);
                                }}
                                className="group relative rounded-full ring-2 ring-transparent hover:ring-primary/60 transition-all cursor-pointer overflow-hidden shrink-0"
                                title="Click to view full size photo"
                              >
                                <img src={assignPhoto} alt={m.full_name} className="h-8 w-8 rounded-full object-cover border border-border group-hover:scale-110 transition-transform" loading="lazy" />
                                <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-full">
                                  <ZoomIn className="h-2.5 w-2.5 text-white" />
                                </div>
                              </button>
                            ) : (
                              <div className="h-8 w-8 rounded-full bg-primary/20 grid place-items-center text-xs font-semibold text-primary shrink-0">
                                {m.full_name.slice(0, 1).toUpperCase()}
                              </div>
                            );
                          })()}
                          <div>
                            <div className="font-medium text-sm leading-none flex items-center gap-2">
                              {m.full_name}
                              {isSent && (
                                <Badge variant="outline" className="text-[10px] text-green-600 border-green-600 bg-green-50 py-0 px-1">
                                  ✓ Sent
                                </Badge>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                              <span>#{m.member_number || 'N/A'}</span>
                              <span>•</span>
                              <span>{m.phone || 'No Phone'}</span>
                            </div>
                          </div>
                        </div>

                        {isSelected && formattedPhone && announcementMessage.trim() && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs text-green-600 hover:text-green-700 hover:bg-green-50 px-2"
                            onClick={(e) => {
                              e.stopPropagation();
                              window.open(
                                `https://wa.me/${formattedPhone}?text=${encodeURIComponent(announcementMessage)}`,
                                '_blank'
                              );
                              setSentMemberIds((prev) => Array.from(new Set([...prev, m.id])));
                            }}
                          >
                            <Send className="h-3 w-3 mr-1" /> Open Chat
                          </Button>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          <DialogFooter className="mt-4 gap-2">
            <Button type="button" variant="outline" onClick={() => setAnnouncementOpen(false)} disabled={sendingBulk}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={sendingBulk}
              className="bg-green-600 hover:bg-green-700 text-white font-medium gap-2"
              onClick={handleSendWhatsApp}
            >
              {sendingBulk ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Dispatching ({validSelectedMembers.length})...
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" /> Send Bulk Announcement ({validSelectedMembers.length})
                </>
              )}
            </Button>
          </DialogFooter>

        </DialogContent>
      </Dialog>

      {/* Save Template Title Dialog */}
      <Dialog open={saveTemplateDialogOpen} onOpenChange={setSaveTemplateDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold flex items-center gap-2">
              <BookmarkPlus className="h-5 w-5 text-primary" />
              Save Announcement Template
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <Label htmlFor="template-title" className="font-medium text-sm">
              Template Title *
            </Label>
            <Input
              id="template-title"
              placeholder="e.g. Welcome message, Fee Reminder, Eid Wish..."
              value={newTemplateTitle}
              onChange={(e) => setNewTemplateTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveTemplate();
              }}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              Saving this will add a quick button under the announcement box so you can reload this text anytime.
            </p>
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSaveTemplateDialogOpen(false);
                setNewTemplateTitle('');
              }}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleSaveTemplate} className="bg-primary text-primary-foreground font-medium">
              <Save className="h-4 w-4 mr-1.5" /> Save Template
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Member Confirmation Dialog */}
      <Dialog open={!!memberToDelete} onOpenChange={(open) => { if (!open) setMemberToDelete(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive font-bold">
              <AlertTriangle className="h-5 w-5" />
              {isAdmin ? 'Delete Member' : 'Request Member Deletion'}
            </DialogTitle>
          </DialogHeader>
          <div className="py-3 text-sm text-muted-foreground">
            {isAdmin ? (
              <>
                Are you sure you want to delete <strong className="text-foreground">{memberToDelete?.full_name}</strong> (Member #{memberToDelete?.member_number || 'N/A'})?
                This will permanently remove the member and their associated records.
              </>
            ) : (
              <>
                As a staff member, your request to delete <strong className="text-foreground">{memberToDelete?.full_name}</strong> (Member #{memberToDelete?.member_number || 'N/A'}) will be submitted for admin approval. The member will not be deleted until an admin approves it.
              </>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setMemberToDelete(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => memberToDelete && deleteMutation.mutate(memberToDelete.id)}
            >
              {deleteMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {isAdmin ? 'Delete Member' : 'Submit Deletion Request'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Full-size Member Photo Lightbox */}
      <PhotoPreviewDialog
        open={fullPhotoPreview.open}
        onOpenChange={(open) => setFullPhotoPreview((prev) => ({ ...prev, open }))}
        photoUrl={fullPhotoPreview.photoUrl}
        title={fullPhotoPreview.title}
        subtitle={fullPhotoPreview.subtitle}
      />
    </div>
  );
}
