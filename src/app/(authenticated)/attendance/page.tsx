'use client';
export const dynamic = 'force-dynamic';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { useCurrentUser } from '@/hooks/use-session';
import { useRole } from '@/hooks/use-role';
import { fetchStaffAttendanceForDate, formatMinutes, StaffDayAttendance } from '@/lib/staff-attendance';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { PhotoPreviewDialog } from '@/components/ui/photo-preview-dialog';
import { normalizeImageSrc } from '@/lib/image-utils';
import {
  CalendarCheck, Plus, Search, Loader2, Clock, LogOut,
  UserCheck, Shield, Coffee, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, UserX, AlertCircle, Wifi, Fingerprint, CheckCircle, Banknote, X, Trash2
} from 'lucide-react';
import { toast } from 'sonner';
import { formatDate } from '@/lib/format';

// ─────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────
type FeeStatus = 'paid' | 'partial' | 'due' | 'overdue';
interface MemberFeeInfo {
  status: FeeStatus;
  amountDue?: number;
  amountPaid?: number;
  totalAmount?: number;
  paidPercent?: number;
  expiresOn?: string;
  unpaidCheckIns?: number;
}

function karachiToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
}

function karachiDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
}

function daysBetweenDates(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

function MembershipExpiryDetails({ expiresOn, unpaidCheckIns }: { expiresOn?: string; unpaidCheckIns?: number }) {
  if (!expiresOn) return null;
  const diff = daysBetweenDates(karachiToday(), expiresOn);

  if (diff >= 0) {
    const remainingLabel = diff === 0
      ? 'Expires today'
      : diff === 1
        ? '1 day remaining'
        : `${diff} days remaining`;
    return (
      <>
        <span className="text-[10px] text-muted-foreground font-medium px-0.5 whitespace-nowrap">
          Expires on {formatDate(expiresOn)}
        </span>
        <span className="text-[10px] text-emerald-400 font-medium px-0.5 whitespace-nowrap">
          {remainingLabel}
        </span>
      </>
    );
  }

  const overdue = Math.abs(diff);
  const visits = unpaidCheckIns ?? 0;
  const overdueLabel = overdue === 1
    ? '1 day since membership expired'
    : `${overdue} days since membership expired`;
  const visitLabel = visits === 1
    ? 'Checked in 1 time before paying'
    : `Checked in ${visits} times before paying`;

  return (
    <>
      <span className="text-[10px] text-red-400 font-semibold px-0.5 whitespace-nowrap">
        Expired on {formatDate(expiresOn)}
      </span>
      <span className="text-[10px] text-red-400 font-medium px-0.5 whitespace-nowrap">
        {overdueLabel}
      </span>
      <span className="text-[10px] text-red-300 font-medium px-0.5 whitespace-nowrap">
        {visitLabel}
      </span>
    </>
  );
}

export default function AttendancePage() {
  const queryClient = useQueryClient();
  const { data: currentUser } = useCurrentUser();
  const { data: userRole } = useRole();

  const [activeTab, setActiveTab] = useState<'member' | 'staff'>('member');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [staffDate, setStaffDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [expandedStaffId, setExpandedStaffId] = useState<string | null>(null);

  // Photo preview modal state
  const [photoPreview, setPhotoPreview] = useState<{
    open: boolean;
    photoUrl: string | null;
    title?: string;
    subtitle?: string;
  }>({ open: false, photoUrl: null });

  const openFullPhoto = (photoUrl: string | null, title?: string, subtitle?: string) => {
    const resolved = normalizeImageSrc(photoUrl);
    if (!resolved) return;
    setPhotoPreview({
      open: true,
      photoUrl: resolved,
      title: title || 'Member Photo',
      subtitle,
    });
  };

  // 1-Day walk-in dialog state
  const [oneDayDialogOpen, setOneDayDialogOpen] = useState(false);
  const [oneDayName, setOneDayName] = useState('');
  const [oneDayAmount, setOneDayAmount] = useState('');
  const [oneDaySubmitting, setOneDaySubmitting] = useState(false);

  // --- Live data state (driven by realtime sockets) ---
  const [attendance, setAttendance] = useState<any[]>([]);
  const [memberFeeStatuses, setMemberFeeStatuses] = useState<Record<string, MemberFeeInfo>>({});
  const [isLoadingMemberAtt, setIsLoadingMemberAtt] = useState(true);
  const [members, setMembers] = useState<any[]>([]);
  const [staffAttendance, setStaffAttendance] = useState<StaffDayAttendance[]>([]);
  const [isLoadingStaffAtt, setIsLoadingStaffAtt] = useState(false);
  const [staffAttError, setStaffAttError] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [lastBiometricPing, setLastBiometricPing] = useState<string | null>(null);
  // --- Member attendance search & fee status filtering ---
  const [feeFilter, setFeeFilter] = useState<'all' | 'unpaid' | 'paid' | 'overdue' | 'due' | 'partial'>('all');
  const [attSearch, setAttSearch] = useState('');
  const [deletingAttId, setDeletingAttId] = useState<string | null>(null);
  const [currentAttPage, setCurrentAttPage] = useState(1);
  const ITEMS_PER_PAGE = 20;

  const isAdmin = userRole === 'admin';

  // ─────────────────────────────────────────────────────────────────
  // Compute fee status from member fee records & member profile
  // ─────────────────────────────────────────────────────────────────
  const computeMembershipExpiry = (memberFees: any[], memberObj?: any): string | undefined => {
    if (!memberObj?.join_date) return undefined;
    const [jYear, jMonth, jDay] = String(memberObj.join_date).split('-').map(Number);
    const joinDay = jDay || 1;

    const paidRecords = (memberFees || []).filter(
      (fr) => fr.paid || (Number(fr.amount_paid) >= Number(fr.amount) && Number(fr.amount) > 0)
    );

    const tenure = Math.max(1, Number(memberObj.tenure_months) || 1);
    const monthlyRate = Number(memberObj.monthly_fee) || 0;
    const trainingFee = Number(memberObj.training_fees) || 0;
    const totalFee = monthlyRate + trainingFee;
    const totalTenureFee = monthlyRate * tenure + trainingFee;
    const memberPaid = Number(memberObj.amount_paid) || 0;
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

    if (!latestPeriod) return memberObj.join_date;

    const [lYear, lMonth] = latestPeriod.split('-').map(Number);
    const nextMonthDate = new Date(lYear, lMonth, 1);
    const nextYear = nextMonthDate.getFullYear();
    const nextMonth = nextMonthDate.getMonth() + 1;
    const daysInNextMonth = new Date(nextYear, nextMonth, 0).getDate();
    const billingDay = Math.min(joinDay, daysInNextMonth);
    return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(billingDay).padStart(2, '0')}`;
  };

  const computeMemberFeeStatus = (memberId: string, memberFees: any[], memberObj?: any): MemberFeeInfo => {
    const now = new Date();
    const currentDay = now.getDate();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const totalFee = ((memberObj?.monthly_fee || 0) + (memberObj?.training_fees || 0));
    const expiresOn = computeMembershipExpiry(memberFees, memberObj);
    const isExpired = Boolean(expiresOn && daysBetweenDates(karachiToday(), expiresOn) < 0);

    // Parse member join date to determine billing day
    const [jYear, jMonth, jDay] = (memberObj?.join_date || '').split('-').map(Number);
    const joinDay = jDay || 1;

    // Determine the active billing cycle month key
    // If membership has already expired, fee is due now (do not wait for upcoming join day)
    const feeNotDueYet = !isExpired && currentDay < joinDay;
    const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevMonthKey = `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, '0')}-01`;
    const activeCycleKey = feeNotDueYet ? prevMonthKey : currentMonthKey;

    // Check tenure coverage
    const tenure = Math.max(1, Number(memberObj?.tenure_months) || 1);
    const lastTenureDate = new Date(jYear || now.getFullYear(), (jMonth || (now.getMonth() + 1)) - 1 + tenure - 1, 1);
    const lastTenurePeriod = `${lastTenureDate.getFullYear()}-${String(lastTenureDate.getMonth() + 1).padStart(2, '0')}-01`;

    // If within registration tenure and member paid registration amount (and not expired)
    if (!isExpired && activeCycleKey <= lastTenurePeriod && Number(memberObj?.amount_paid) >= totalFee && totalFee > 0) {
      return { status: 'paid', expiresOn };
    }

    if (!memberFees || memberFees.length === 0) {
      if (totalFee > 0) {
        // No fee records but fee exists — check if fee is not due yet
        if (feeNotDueYet) return { status: 'paid', expiresOn };
        return { status: isExpired ? 'overdue' : 'due', amountDue: totalFee, totalAmount: totalFee, expiresOn };
      }
      return { status: 'paid', expiresOn };
    }

    // Find the fee record for the active billing cycle
    const activeFee = memberFees.find((fr) => fr.period_month === activeCycleKey);

    // If the active cycle fee record is marked fully paid
    if (activeFee && activeFee.paid) {
      return { status: 'paid', expiresOn };
    }

    // If active record exists with full payment via amount_paid
    if (activeFee) {
      const feeAmount = Number(activeFee.amount) || 0;
      const discount = Number(activeFee.discount) || 0;
      const amountPaid = Number(activeFee.amount_paid) || 0;
      const netDue = Math.max(0, feeAmount - discount - amountPaid);

      if (netDue <= 0) {
        return { status: 'paid', expiresOn };
      }

      // Partial payment
      if (amountPaid > 0) {
        const effectiveDue = Math.max(feeAmount - discount, 1);
        const paidPercent = Math.round((amountPaid / effectiveDue) * 100);
        return {
          status: 'partial',
          amountDue: netDue,
          amountPaid,
          totalAmount: feeAmount - discount,
          paidPercent,
          expiresOn,
        };
      }
    }

    // If fee not due yet (before billing day) and no unpaid active cycle record
    if (feeNotDueYet && !activeFee) {
      return { status: 'paid', expiresOn };
    }

    // Check for overdue: past the period_end, membership expired, or past billing day + grace
    const isOverdue = isExpired || (!feeNotDueYet && (
      (activeFee?.period_end && new Date(activeFee.period_end) < today) ||
      currentDay > (joinDay + 5)
    ));

    const amountDue = activeFee
      ? Math.max(0, Number(activeFee.amount) - Number(activeFee.discount || 0) - Number(activeFee.amount_paid || 0))
      : totalFee;

    const feeAmount = activeFee ? Number(activeFee.amount) || 0 : totalFee;
    const discount = activeFee ? Number(activeFee.discount) || 0 : 0;

    return {
      status: isOverdue ? 'overdue' : 'due',
      amountDue,
      totalAmount: feeAmount - discount,
      expiresOn,
    };
  };

  // ─────────────────────────────────────────────────────────────────
  // Fetch member attendance for a date
  // ─────────────────────────────────────────────────────────────────
  const loadMemberAttendance = useCallback(async (forDate: string) => {
    setIsLoadingMemberAtt(true);
    const nextDay = new Date(forDate);
    nextDay.setDate(nextDay.getDate() + 1);
    const { data, error } = await supabase
      .from('attendance')
      .select('*, members(id, full_name, phone, member_number, photo_url, monthly_fee, training_fees, join_date, tenure_months, amount_paid), profiles(full_name)')
      .gte('check_in', `${forDate}T00:00:00`)
      .lt('check_in', nextDay.toISOString().slice(0, 10) + 'T00:00:00')
      .order('check_in', { ascending: false });
    // Note: guest_name and notes columns added in migration 019

    if (!error && data) {
      setAttendance(data ?? []);

      // Track last biometric device activity
      const lastBio = (data ?? []).find((a: any) => a.source === 'biometric');
      if (lastBio) setLastBiometricPing(lastBio.check_in);

      // Fetch latest fee status for each member present
      const memberIds = Array.from(new Set(data.map((a: any) => a.member_id).filter(Boolean)));
      if (memberIds.length > 0) {
        let feeData: any[] = [];
        try {
          feeData = await fetchAllRows((from, to) => supabase
            .from('fee_records')
            .select('id, member_id, paid, amount, discount, amount_paid, period_month, period_end')
            .in('member_id', memberIds)
            .order('period_month', { ascending: false })
            .order('id')
            .range(from, to));
        } catch (feeErr) {
          console.error('Error loading fee records for attendance:', feeErr);
        }

        const feeRecordsByMember: Record<string, any[]> = {};
        feeData.forEach((fr: any) => {
          if (!feeRecordsByMember[fr.member_id]) {
            feeRecordsByMember[fr.member_id] = [];
          }
          feeRecordsByMember[fr.member_id].push(fr);
        });

        const memberMap: Record<string, any> = {};
        data.forEach((a: any) => {
          if (a.member_id && a.members) {
            memberMap[a.member_id] = a.members;
          }
        });

        const feeMap: Record<string, MemberFeeInfo> = {};
        memberIds.forEach((mId: string) => {
          feeMap[mId] = computeMemberFeeStatus(mId, feeRecordsByMember[mId] || [], memberMap[mId]);
        });

        const todayStr = karachiToday();
        const expiredIds = memberIds.filter((mId: string) => {
          const expiresOn = feeMap[mId]?.expiresOn;
          return !!expiresOn && expiresOn < todayStr;
        });

        if (expiredIds.length > 0) {
          const earliest = expiredIds
            .map((mId: string) => feeMap[mId].expiresOn as string)
            .sort()[0];
          const rangeStart = new Date(`${earliest}T00:00:00+05:00`);
          rangeStart.setDate(rangeStart.getDate() - 1);

          const { data: visits, error: visitErr } = await supabase
            .from('attendance')
            .select('member_id, check_in')
            .in('member_id', expiredIds)
            .gte('check_in', rangeStart.toISOString())
            .limit(5000);

          if (visitErr) {
            console.error('Error loading unpaid check-ins:', visitErr);
          }

          const counts: Record<string, number> = {};
          (visits || []).forEach((visit: any) => {
            const expiresOn = feeMap[visit.member_id]?.expiresOn;
            if (!expiresOn || !visit.check_in) return;
            if (karachiDate(visit.check_in) >= expiresOn) {
              counts[visit.member_id] = (counts[visit.member_id] || 0) + 1;
            }
          });

          expiredIds.forEach((mId: string) => {
            feeMap[mId].unpaidCheckIns = counts[mId] || 0;
          });
        }

        setMemberFeeStatuses(feeMap);
      } else {
        setMemberFeeStatuses({});
      }
    }
    setIsLoadingMemberAtt(false);
  }, []);

  // ─────────────────────────────────────────────────────────────────
  // Fetch members list (active & inactive)
  // ─────────────────────────────────────────────────────────────────
  const loadMembers = useCallback(async () => {
    const { data } = await supabase
      .from('members')
      .select('id, full_name, phone, member_number, photo_url, active, join_date, tenure_months, monthly_fee, training_fees, amount_paid')
      .order('full_name');
    setMembers(data ?? []);
  }, []);

  // ─────────────────────────────────────────────────────────────────
  // Fetch staff attendance for a date
  // ─────────────────────────────────────────────────────────────────
  const loadStaffAttendance = useCallback(async (forDate: string) => {
    if (!isAdmin) return;
    setIsLoadingStaffAtt(true);
    setStaffAttError(null);
    try {
      const result = await fetchStaffAttendanceForDate(forDate);
      setStaffAttendance(result);
    } catch (err: any) {
      setStaffAttError(err.message || 'Failed to load staff attendance');
    } finally {
      setIsLoadingStaffAtt(false);
    }
  }, [isAdmin]);

  // ─────────────────────────────────────────────────────────────────
  // Initial data loads
  // ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    loadMemberAttendance(date);
  }, [date, loadMemberAttendance]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    if (isAdmin) {
      loadStaffAttendance(staffDate);
    }
  }, [staffDate, isAdmin, loadStaffAttendance]);

  // ─────────────────────────────────────────────────────────────────
  // REALTIME: Member attendance socket & fee records socket
  // ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    const channel = supabase
      .channel('rt-member-attendance')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'attendance' },
        () => {
          loadMemberAttendance(date);
        }
      )
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    const feeChannel = supabase
      .channel('rt-member-fee-records-attendance')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'fee_records' },
        () => {
          loadMemberAttendance(date);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
      supabase.removeChannel(feeChannel);
    };
  }, [date, loadMemberAttendance]);

  // ─────────────────────────────────────────────────────────────────
  // REALTIME: Staff attendance socket (admin only)
  // ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isAdmin) return;

    const channel = supabase
      .channel('rt-staff-attendance')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'staff_attendance' },
        () => {
          loadStaffAttendance(staffDate);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'staff_breaks' },
        () => {
          loadStaffAttendance(staffDate);
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [isAdmin, staffDate, loadStaffAttendance]);

  // ─────────────────────────────────────────────────────────────────
  // Mutations
  // ─────────────────────────────────────────────────────────────────
  const markAttendance = useMutation({
    mutationFn: async (memberId: string) => {
      const punchTime = new Date();
      const memberObj = members.find((m: any) => m.id === memberId);
      const wasInactive = memberObj && memberObj.active === false;

      const { error } = await supabase.from('attendance').insert({
        member_id: memberId,
        marked_by: currentUser?.id,
        check_in: punchTime.toISOString(),
        source: 'manual',
      });
      if (error) {
        if (error.code === '23505') throw new Error('Already marked for today');
        throw error;
      }

      // If member was inactive, reactivate them and log notification
      if (wasInactive) {
        const { data: prevAtt } = await supabase
          .from('attendance')
          .select('check_in')
          .eq('member_id', memberId)
          .lt('check_in', punchTime.toISOString())
          .order('check_in', { ascending: false })
          .limit(1)
          .maybeSingle();

        const lastCheckInBefore = prevAtt?.check_in || null;
        const baseDate = lastCheckInBefore ? new Date(lastCheckInBefore) : new Date(memberObj?.join_date || punchTime);
        const daysInactive = Math.max(0, Math.floor((punchTime.getTime() - baseDate.getTime()) / (1000 * 60 * 60 * 24)));

        const { error: updateErr } = await supabase
          .from('members')
          .update({
            active: true,
            inactive_reason: null,
            updated_at: punchTime.toISOString(),
          })
          .eq('id', memberId);

        if (updateErr) {
          await supabase
            .from('members')
            .update({
              active: true,
              updated_at: punchTime.toISOString(),
            })
            .eq('id', memberId);
        }

        const feeInfo = memberFeeStatuses[memberId];
        const isPaid = feeInfo ? feeInfo.status === 'paid' : true;

        try {
          await supabase.from('inactive_member_notifications').insert({
            member_id: memberId,
            member_name: memberObj?.full_name || 'Member',
            member_number: memberObj?.member_number || null,
            member_photo_url: memberObj?.photo_url && memberObj.photo_url.length < 2048 ? memberObj.photo_url : null,
            check_in_time: punchTime.toISOString(),
            last_check_in_before: lastCheckInBefore,
            days_inactive: daysInactive,
            fee_status: isPaid ? 'paid' : 'unpaid',
            fee_amount_due: feeInfo?.amountDue || 0,
            is_cleared: false,
          });
        } catch (e) {
          console.warn('[Attendance] Could not log inactive notification:', e);
        }
      }

      // If fee is due or overdue, send notification for red popup alert
      const feeInfo = memberFeeStatuses[memberId];
      if (feeInfo && (feeInfo.status === 'due' || feeInfo.status === 'overdue')) {
        await supabase.from('biometric_notifications').insert({
          type: 'checkin',
          member_id: memberId,
          member_name: memberObj?.full_name || 'Member',
          member_photo_url: memberObj?.photo_url || null,
          member_number: memberObj?.member_number || null,
          fee_status: feeInfo.status,
          fee_amount_due: feeInfo.amountDue || null,
          check_in_time: punchTime.toISOString(),
        });
      }
      return { memberId, feeInfo, wasInactive, memberName: memberObj?.full_name };
    },
    onSuccess: (res) => {
      if (res?.wasInactive) {
        toast.success(`${res.memberName} reactivated to Active & attendance marked!`);
        queryClient.invalidateQueries({ queryKey: ['inactive-reactivations-badge'] });
      } else if (res?.feeInfo && (res.feeInfo.status === 'due' || res.feeInfo.status === 'overdue')) {
        toast.warning(`Attendance marked — Fee is ${res.feeInfo.status.toUpperCase()} (PKR ${res.feeInfo.amountDue?.toLocaleString() || 0})`);
      } else {
        toast.success('Attendance marked');
      }
      setDialogOpen(false);
      loadMembers();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const checkOutMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from('attendance')
        .update({ check_out: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Check-out marked');
      setDialogOpen(false);
    },
    onError: (e: any) => toast.error(e.message),
  });

  // ─────────────────────────────────────────────────────────────────
  // 1-Day walk-in handler
  // ─────────────────────────────────────────────────────────────────
  const handleOneDaySubmit = async () => {
    const name = oneDayName.trim();
    const amount = Number(oneDayAmount);

    if (!name) {
      toast.error('Please enter visitor name');
      return;
    }

    setOneDaySubmitting(true);
    try {
      // Only use columns that actually exist in the DB schema.
      // guest_name + notes added via migration 019.
      // member_id is nullable after migration 019.
      // Amount is stored in notes for reference.
      const noteText = amount > 0
        ? `1-Day PKR ${amount}`
        : '1-Day Walk-in';

      const { error } = await supabase.from('attendance').insert({
        guest_name: name,
        notes: noteText,
        marked_by: currentUser?.id,
        source: 'manual',
        // member_id intentionally omitted — nullable after migration 019
      });

      if (error) throw error;

      toast.success(`Walk-in attendance marked for ${name}`);
      setOneDayDialogOpen(false);
      setOneDayName('');
      setOneDayAmount('');
    } catch (e: any) {
      toast.error(e.message || 'Failed to mark attendance');
    } finally {
      setOneDaySubmitting(false);
    }
  };

  const handleDeleteAttendance = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to remove attendance for ${name}?`)) return;
    setDeletingAttId(id);
    try {
      const res = await fetch(`/api/attendance?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const result = await res.json();
      if (!res.ok || result.error) {
        const { error } = await supabase.from('attendance').delete().eq('id', id);
        if (error) throw new Error(result.error || error.message);
      }
      toast.success(`Attendance removed for ${name}`);
      loadMemberAttendance(date);
    } catch (err: any) {
      toast.error(err.message || 'Failed to remove attendance');
    } finally {
      setDeletingAttId(null);
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Helpers
  // ─────────────────────────────────────────────────────────────────
  const filteredMembers = members.filter((m: any) =>
    m.full_name.toLowerCase().includes(memberSearch.toLowerCase()) ||
    (m.phone || '').includes(memberSearch) ||
    (m.member_number || '').toLowerCase().includes(memberSearch.toLowerCase())
  );

  const presentUnpaidCount = useMemo(() => {
    return attendance.filter((a: any) => {
      if (!a.member_id && a.guest_name) return false;
      const status = a.member_id ? memberFeeStatuses[a.member_id]?.status : undefined;
      return status !== 'paid';
    }).length;
  }, [attendance, memberFeeStatuses]);

  const presentPaidCount = useMemo(() => {
    return Math.max(0, attendance.length - presentUnpaidCount);
  }, [attendance.length, presentUnpaidCount]);

  const filteredAttendance = useMemo(() => {
    return attendance.filter((a: any) => {
      const displayName = a.members?.full_name || a.guest_name || a.notes?.replace(/^1-Day Walk-in: /, '').split(' | ')[0] || 'Walk-in Guest';
      const displayPhone = a.members?.phone || '';

      if (attSearch.trim()) {
        const q = attSearch.toLowerCase();
        const matchName = displayName.toLowerCase().includes(q);
        const matchPhone = displayPhone.toLowerCase().includes(q);
        const matchMemberNum = (a.members?.member_number || '').toLowerCase().includes(q);
        if (!matchName && !matchPhone && !matchMemberNum) return false;
      }

      const isPaid = (!a.member_id && a.guest_name) || (a.member_id ? memberFeeStatuses[a.member_id]?.status === 'paid' : false);
      const status = a.member_id ? (memberFeeStatuses[a.member_id]?.status || 'due') : (isPaid ? 'paid' : 'due');

      if (feeFilter === 'unpaid') return !isPaid;
      if (feeFilter === 'paid') return isPaid;
      if (feeFilter === 'overdue') return status === 'overdue';
      if (feeFilter === 'due') return status === 'due';
      if (feeFilter === 'partial') return status === 'partial';

      return true;
    });
  }, [attendance, memberFeeStatuses, attSearch, feeFilter]);

  // Reset page to 1 when filters change
  useEffect(() => { setCurrentAttPage(1); }, [attSearch, feeFilter, date]);

  // Pagination computed values
  const totalAttPages = Math.max(1, Math.ceil(filteredAttendance.length / ITEMS_PER_PAGE));
  const safeAttPage = Math.min(currentAttPage, totalAttPages);
  const paginatedAttendance = filteredAttendance.slice(
    (safeAttPage - 1) * ITEMS_PER_PAGE,
    safeAttPage * ITEMS_PER_PAGE
  );

  const formatTimeStr = (isoStr: string | null) => {
    if (!isoStr) return '—';
    return new Date(isoStr).toLocaleTimeString('en-PK', {
      hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi',
    });
  };

  // ─────────────────────────────────────────────────────────────────
  // Fee Status Badge Component
  // ─────────────────────────────────────────────────────────────────
  const FeeStatusBadge = ({ memberId, record }: { memberId: string | null; record?: any }) => {
    // Determine fee info: prefer computed map, then inline record data
    let feeInfo: MemberFeeInfo | undefined = memberId ? memberFeeStatuses[memberId] : undefined;

    // Walk-in guests (no member_id, guest_name set) always count as Fee Paid
    if (!memberId && record?.guest_name) {
      feeInfo = { status: 'paid' };
    }

    // If still nothing and no member, show "No Record"
    if (!feeInfo) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-muted/30 text-muted-foreground border border-border/40">
          No Record
        </span>
      );
    }

    const { status, amountDue, amountPaid, paidPercent, expiresOn, unpaidCheckIns } = feeInfo;
    const expiryDetails = (
      <MembershipExpiryDetails expiresOn={expiresOn} unpaidCheckIns={unpaidCheckIns} />
    );

    if (status === 'paid') {
      return (
        <div className="flex flex-col gap-1 items-start">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
            <CheckCircle className="h-3.5 w-3.5" />
            Fee Paid
          </span>
          {expiryDetails}
        </div>
      );
    }

    if (status === 'partial') {
      return (
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-500/15 text-blue-400 border border-blue-500/30">
            <Banknote className="h-3.5 w-3.5" />
            Partial {paidPercent !== undefined ? `(${paidPercent}%)` : ''}
          </span>
          {(amountPaid !== undefined || amountDue !== undefined) && (
            <div className="text-[10px] text-muted-foreground px-1">
              {amountPaid !== undefined && <span className="text-blue-400">Paid: PKR {amountPaid.toLocaleString()}</span>}
              {amountPaid !== undefined && amountDue !== undefined && <span className="mx-1">·</span>}
              {amountDue !== undefined && <span>Remaining: PKR {amountDue.toLocaleString()}</span>}
            </div>
          )}
          {/* Progress bar */}
          {paidPercent !== undefined && (
            <div className="w-24 h-1.5 bg-border/50 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-400 rounded-full transition-all"
                style={{ width: `${Math.min(paidPercent, 100)}%` }}
              />
            </div>
          )}
          {expiryDetails}
        </div>
      );
    }

    if (status === 'overdue') {
      return (
        <div className="flex flex-col gap-1 items-start">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-500/15 text-red-400 border border-red-500/30">
            <AlertCircle className="h-3.5 w-3.5" />
            Overdue {amountDue ? `(PKR ${amountDue.toLocaleString()})` : ''}
          </span>
          {expiryDetails}
        </div>
      );
    }

    // due
    return (
      <div className="flex flex-col gap-1 items-start">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30">
          <Clock className="h-3.5 w-3.5" />
          Fee Due {amountDue ? `(PKR ${amountDue.toLocaleString()})` : ''}
        </span>
        {expiryDetails}
      </div>
    );
  };
  // ─────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────
  return (
    <div className="p-4 md:p-6 lg:p-8 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-primary/10 grid place-items-center text-primary">
            <CalendarCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-display font-bold tracking-tight">Attendance</h1>
            <div className="flex items-center gap-1.5 mt-0.5">
              <Wifi className={`h-3 w-3 ${realtimeConnected ? 'text-emerald-500' : 'text-muted-foreground'}`} />
              <p className="text-xs text-muted-foreground">
                {realtimeConnected ? 'Live updates active' : 'Connecting...'}
              </p>
            </div>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={(val) => setActiveTab(val as 'member' | 'staff')}>
          <TabsList className="bg-accent/50 p-1 border border-border/50">
            <TabsTrigger value="member" className="flex items-center gap-2">
              <UserCheck className="h-4 w-4" />
              Member Attendance
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="staff" className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-primary" />
                Staff Attendance
              </TabsTrigger>
            )}
          </TabsList>
        </Tabs>
      </div>

      <Tabs value={activeTab} onValueChange={(val) => setActiveTab(val as 'member' | 'staff')}>
        {/* ═══ MEMBER ATTENDANCE ═══ */}
        <TabsContent value="member" className="space-y-4">
          {/* Biometric Device Status Card */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 rounded-xl border border-border/60 bg-card/60 shadow-sm">
            <div className="flex items-center gap-3">
              <div className={`h-9 w-9 rounded-full grid place-items-center shrink-0 ${
                lastBiometricPing
                  ? 'bg-violet-500/15 border border-violet-500/30'
                  : 'bg-muted/40 border border-border/40'
              }`}>
                <Fingerprint className={`h-4 w-4 ${
                  lastBiometricPing ? 'text-violet-400' : 'text-muted-foreground'
                }`} />
              </div>
              <div>
                <p className="text-xs font-semibold text-foreground">ZKTeco K50 Biometric</p>
                <p className="text-xs text-muted-foreground">
                  {lastBiometricPing
                    ? <>Last scan: <span className="font-mono text-violet-400">{new Date(lastBiometricPing).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' })}</span></>
                    : 'No biometric scans today'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {lastBiometricPing ? (
                <span className="flex items-center gap-1.5 text-[11px] text-violet-400 bg-violet-500/10 border border-violet-500/20 rounded-full px-2.5 py-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-violet-400 animate-pulse" />
                  Device Active
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground bg-accent/30 border border-border/40 rounded-full px-2.5 py-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
                  Awaiting Device
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 bg-card p-4 rounded-xl border border-border/60 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-[200px] max-w-xs flex-1">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search present members..."
                  value={attSearch}
                  onChange={(e) => setAttSearch(e.target.value)}
                  className="pl-9 h-9 text-xs bg-background/50"
                />
              </div>

              {/* Fee status filter pills */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  type="button"
                  variant={feeFilter === 'all' ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setFeeFilter('all')}
                  className="h-8 text-xs font-medium px-2.5"
                >
                  All ({attendance.length})
                </Button>

                <Button
                  type="button"
                  variant={feeFilter === 'unpaid' ? 'destructive' : 'outline'}
                  size="sm"
                  onClick={() => setFeeFilter('unpaid')}
                  className={`h-8 text-xs font-medium px-2.5 gap-1.5 transition-colors ${
                    feeFilter === 'unpaid'
                      ? 'bg-red-600 text-white hover:bg-red-700'
                      : presentUnpaidCount > 0
                      ? 'border-red-500/40 text-red-400 bg-red-500/10 hover:bg-red-500/20'
                      : 'text-muted-foreground'
                  }`}
                >
                  <AlertCircle className="h-3.5 w-3.5" />
                  Unpaid ({presentUnpaidCount})
                </Button>

                <Button
                  type="button"
                  variant={feeFilter === 'paid' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFeeFilter('paid')}
                  className={`h-8 text-xs font-medium px-2.5 gap-1.5 transition-colors ${
                    feeFilter === 'paid'
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10'
                  }`}
                >
                  <CheckCircle className="h-3.5 w-3.5" />
                  Paid ({presentPaidCount})
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5 items-center shrink-0">
              <Input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-36 h-9 text-xs"
              />
              {/* 1-Day Walk-in Button */}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOneDayDialogOpen(true)}
                className="h-9 gap-1.5 border-amber-500/40 text-amber-500 hover:bg-amber-500/10 hover:text-amber-400 text-xs"
              >
                <Banknote className="h-3.5 w-3.5" />
                1 Day
              </Button>
              <Button size="sm" onClick={() => setDialogOpen(true)} className="h-9 text-xs">
                <Plus className="h-3.5 w-3.5 mr-1" /> Mark Member
              </Button>
            </div>
          </div>

          <Card className="border-border/60">
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-accent/20">
                      <th className="text-left p-4 font-medium text-muted-foreground">Member</th>
                      <th className="text-left p-4 font-medium text-muted-foreground">Check In</th>
                      <th className="text-left p-4 font-medium text-muted-foreground">Fee Status</th>
                      <th className="text-left p-4 font-medium text-muted-foreground hidden md:table-cell">Source</th>
                      <th className="text-left p-4 font-medium text-muted-foreground hidden sm:table-cell">Marked By</th>
                      {isAdmin && <th className="text-right p-4 font-medium text-muted-foreground">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {isLoadingMemberAtt ? (
                      <tr>
                        <td colSpan={isAdmin ? 6 : 5} className="text-center py-12">
                          <Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" />
                        </td>
                      </tr>
                    ) : attendance.length === 0 ? (
                      <tr>
                        <td colSpan={isAdmin ? 6 : 5} className="text-center py-12 text-muted-foreground">
                          No member attendance records for this date
                        </td>
                      </tr>
                    ) : filteredAttendance.length === 0 ? (
                      <tr>
                        <td colSpan={isAdmin ? 6 : 5} className="text-center py-12 text-muted-foreground">
                          {feeFilter === 'unpaid' ? (
                            <div className="flex flex-col items-center gap-2">
                              <CheckCircle className="h-8 w-8 text-emerald-500/60" />
                              <p className="font-medium text-foreground">No unpaid members present today!</p>
                              <p className="text-xs text-muted-foreground">All present members have paid their fees.</p>
                            </div>
                          ) : (
                            <p>No matching attendance records found</p>
                          )}
                        </td>
                      </tr>
                    ) : (
                      paginatedAttendance.map((a: any) => {
                        const displayName = a.members?.full_name || a.guest_name || a.notes?.replace(/^1-Day Walk-in: /, '').split(' | ')[0] || 'Walk-in Guest';
                        const displayPhone = a.members?.phone || (a.guest_name ? '1-Day Visit' : null);
                        const photoUrl = normalizeImageSrc(a.members?.photo_url);

                        return (
                          <tr key={a.id} className="border-b border-border/50 hover:bg-accent/30 transition-colors">
                            <td className="p-4">
                              <div className="flex items-center gap-3">
                                {photoUrl ? (
                                  <div
                                    className="relative group/avatar cursor-pointer shrink-0"
                                    onClick={() =>
                                      openFullPhoto(
                                        photoUrl,
                                        displayName,
                                        `Member #${a.members?.member_number || 'N/A'}`
                                      )
                                    }
                                    title="Click to view full size photo"
                                  >
                                    <img
                                      src={photoUrl}
                                      alt={displayName}
                                      className="h-10 w-10 rounded-full object-cover border border-border/80 group-hover/avatar:scale-105 group-hover/avatar:ring-2 group-hover/avatar:ring-primary/50 transition-all"
                                      loading="lazy"
                                    />
                                  </div>
                                ) : (
                                  <div className={`h-10 w-10 rounded-full grid place-items-center text-xs font-semibold shrink-0 ${
                                    a.member_id ? 'bg-primary/20 text-primary' : 'bg-amber-500/20 text-amber-400'
                                  }`}>
                                    {displayName.slice(0, 1).toUpperCase()}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="font-medium truncate">{displayName}</p>
                                  {displayPhone && <p className="text-xs text-muted-foreground truncate">{displayPhone}</p>}
                                  {a.members?.member_number && (
                                    <p className="text-xs font-mono text-muted-foreground/70"># {a.members.member_number}</p>
                                  )}
                                  {!a.member_id && (
                                    <span className="text-[10px] bg-amber-500/15 text-amber-400 border border-amber-500/20 rounded px-1.5 py-0.5">
                                      Walk-in
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="p-4">
                              <div className="flex items-center gap-2 font-mono text-xs">
                                <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                                {new Date(a.check_in).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' })}
                              </div>
                            </td>
                            <td className="p-4">
                              <FeeStatusBadge memberId={a.member_id} record={a} />
                            </td>
                            <td className="p-4 hidden md:table-cell">
                              {a.source === 'biometric' ? (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-violet-500/15 text-violet-400 border border-violet-500/25">
                                  <Fingerprint className="h-3 w-3" />
                                  Biometric
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-accent text-muted-foreground border border-border/50">
                                  ✍️ Manual
                                </span>
                              )}
                            </td>
                            <td className="p-4 hidden sm:table-cell text-muted-foreground">
                              {a.source === 'biometric' ? (
                                <span className="text-violet-400/70 text-xs italic">Fingerprint Device</span>
                              ) : (
                                a.profiles?.full_name || '—'
                              )}
                            </td>
                            {isAdmin && (
                              <td className="p-4 text-right">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
                                  title={`Remove attendance for ${displayName}`}
                                  disabled={deletingAttId === a.id}
                                  onClick={() => handleDeleteAttendance(a.id, displayName)}
                                >
                                  {deletingAttId === a.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-red-400" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5 text-red-400/70 hover:text-red-400" />
                                  )}
                                </Button>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination Footer */}
              {filteredAttendance.length > ITEMS_PER_PAGE && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-border/50">
                  <p className="text-xs text-muted-foreground">
                    Showing <span className="font-semibold text-foreground">{(safeAttPage - 1) * ITEMS_PER_PAGE + 1}</span> to{' '}
                    <span className="font-semibold text-foreground">{Math.min(safeAttPage * ITEMS_PER_PAGE, filteredAttendance.length)}</span>{' '}
                    of <span className="font-semibold text-foreground">{filteredAttendance.length}</span> members
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentAttPage(1)}
                      disabled={safeAttPage === 1}
                      title="First page"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      <ChevronLeft className="h-4 w-4 -ml-2.5" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentAttPage((p) => Math.max(1, p - 1))}
                      disabled={safeAttPage === 1}
                      title="Previous page"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>

                    {/* Page numbers */}
                    {Array.from({ length: totalAttPages }, (_, i) => i + 1)
                      .filter((pg) => pg === 1 || pg === totalAttPages || Math.abs(pg - safeAttPage) <= 1)
                      .reduce<(number | string)[]>((acc, pg, idx, arr) => {
                        if (idx > 0 && pg - (arr[idx - 1] as number) > 1) acc.push('...');
                        acc.push(pg);
                        return acc;
                      }, [])
                      .map((pg, idx) =>
                        pg === '...' ? (
                          <span key={`ellipsis-${idx}`} className="px-1 text-muted-foreground text-sm select-none">…</span>
                        ) : (
                          <Button
                            key={pg}
                            variant={pg === safeAttPage ? 'default' : 'outline'}
                            size="icon"
                            className="h-8 w-8 text-xs font-semibold"
                            onClick={() => setCurrentAttPage(pg as number)}
                          >
                            {pg}
                          </Button>
                        )
                      )}

                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentAttPage((p) => Math.min(totalAttPages, p + 1))}
                      disabled={safeAttPage === totalAttPages}
                      title="Next page"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setCurrentAttPage(totalAttPages)}
                      disabled={safeAttPage === totalAttPages}
                      title="Last page"
                    >
                      <ChevronRight className="h-4 w-4" />
                      <ChevronRight className="h-4 w-4 -ml-2.5" />
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══ STAFF ATTENDANCE (Admin Only) ═══ */}
        {isAdmin && (
          <TabsContent value="staff" className="space-y-6">
            {/* Top Bar */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-card p-4 rounded-xl border border-border/60 shadow-sm">
              <div>
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-primary" />
                  <h2 className="font-semibold text-base">Automatic Staff Attendance &amp; Sessions</h2>
                  <span className="flex items-center gap-1 text-[11px] text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 rounded-full px-2 py-0.5">
                    <Wifi className="h-2.5 w-2.5" /> Live
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Auto-tracked on login/logout. Updates instantly via WebSocket.
                </p>
              </div>
              <div className="flex items-center gap-3 w-full sm:w-auto">
                <span className="text-xs text-muted-foreground whitespace-nowrap">Date:</span>
                <Input
                  type="date"
                  value={staffDate}
                  onChange={(e) => setStaffDate(e.target.value)}
                  className="w-full sm:w-40"
                />
              </div>
            </div>

            {/* Error Banner */}
            {staffAttError && (
              <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm flex items-center gap-3">
                <AlertCircle className="h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">Staff Attendance Error</p>
                  <p className="text-xs opacity-90">{staffAttError}</p>
                </div>
              </div>
            )}

            {/* Summary Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              {[
                {
                  label: 'Active Now',
                  count: staffAttendance.filter((s) => s.status === 'active').length,
                  color: 'emerald',
                  icon: UserCheck,
                },
                {
                  label: 'On Break',
                  count: staffAttendance.filter((s) => s.status === 'on_break').length,
                  color: 'amber',
                  icon: Coffee,
                },
                {
                  label: 'Logged Out',
                  count: staffAttendance.filter((s) => s.status === 'logged_out').length,
                  color: 'slate',
                  icon: LogOut,
                },
                {
                  label: 'Absent',
                  count: staffAttendance.filter((s) => s.status === 'absent').length,
                  color: 'rose',
                  icon: UserX,
                },
              ].map(({ label, count, color, icon: Icon }) => (
                <Card key={label} className="border-border/60 bg-card/60">
                  <CardContent className="p-4 flex items-center justify-between">
                    <div>
                      <p className="text-xs text-muted-foreground font-medium">{label}</p>
                      <p className={`text-2xl font-bold text-${color}-${color === 'slate' ? '400' : '500'}`}>
                        {count}
                      </p>
                    </div>
                    <div className={`h-10 w-10 rounded-full bg-${color}-500/10 grid place-items-center text-${color}-${color === 'slate' ? '400' : '500'}`}>
                      <Icon className="h-5 w-5" />
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* Staff Cards */}
            {isLoadingStaffAtt ? (
              <div className="text-center py-16">
                <Loader2 className="h-8 w-8 animate-spin mx-auto text-muted-foreground" />
                <p className="text-sm text-muted-foreground mt-2">Loading staff sessions...</p>
              </div>
            ) : staffAttendance.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12 text-muted-foreground">
                  No staff profiles found.
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {staffAttendance.map((staff) => {
                  const isExpanded = expandedStaffId === staff.profileId;
                  return (
                    <Card key={staff.profileId} className="border-border/60 transition-all hover:border-border">
                      <CardContent className="p-4 sm:p-5">
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                          {/* Staff Info */}
                          <div className="flex items-center gap-4 min-w-0">
                            <div className="h-11 w-11 rounded-full bg-primary/15 grid place-items-center text-sm font-bold text-primary shrink-0">
                              {staff.fullName.slice(0, 1).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <h3 className="font-semibold text-base truncate">{staff.fullName}</h3>
                                <Badge variant="outline" className="text-[10px] capitalize px-2 py-0">
                                  {staff.role}
                                </Badge>
                              </div>
                              <p className="text-xs text-muted-foreground truncate">{staff.email}</p>
                            </div>
                          </div>

                          {/* Metrics */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-accent/20 p-3 rounded-lg border border-border/40">
                            <div>
                              <p className="text-muted-foreground">Status</p>
                              {staff.status === 'active' ? (
                                <Badge className="bg-emerald-500/15 text-emerald-500 border-emerald-500/30 font-medium text-[11px] mt-0.5">
                                  ● Active Now
                                </Badge>
                              ) : staff.status === 'on_break' ? (
                                <Badge className="bg-amber-500/15 text-amber-500 border-amber-500/30 font-medium text-[11px] mt-0.5 animate-pulse inline-flex items-center gap-1">
                                  <Coffee className="h-3 w-3" /> On Break
                                </Badge>
                              ) : staff.status === 'logged_out' ? (
                                <Badge variant="secondary" className="text-[11px] mt-0.5">
                                  Logged Out
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-rose-400 border-rose-500/30 text-[11px] mt-0.5">
                                  No Login
                                </Badge>
                              )}
                            </div>
                            <div>
                              <p className="text-muted-foreground">First Login</p>
                              <p className="font-mono font-semibold mt-0.5">{formatTimeStr(staff.firstLogin)}</p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">Work Hours</p>
                              <p className="font-mono font-semibold text-primary mt-0.5">
                                {formatMinutes(staff.totalWorkingMinutes)}
                              </p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">Break Time</p>
                              <p className="font-mono font-semibold text-amber-500 mt-0.5">
                                {formatMinutes(staff.totalBreakMinutes)}
                              </p>
                            </div>
                          </div>

                          {/* Expand */}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setExpandedStaffId(isExpanded ? null : staff.profileId)}
                            className="self-end lg:self-center text-xs text-muted-foreground hover:text-foreground"
                          >
                            {isExpanded ? (
                              <>Hide Timeline <ChevronUp className="h-4 w-4 ml-1" /></>
                            ) : (
                              <>Sessions ({staff.sessions.length}) <ChevronDown className="h-4 w-4 ml-1" /></>
                            )}
                          </Button>
                        </div>

                        {/* Session Timeline */}
                        {isExpanded && (
                          <div className="mt-5 pt-4 border-t border-border/50 space-y-4">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                              <Clock className="h-3.5 w-3.5 text-primary" />
                              Session &amp; Break Timeline
                            </h4>

                            {/* Explicit Staff Breaks */}
                            {staff.breaks.length > 0 && (
                              <div className="space-y-2">
                                <p className="text-[11px] font-semibold text-amber-500 uppercase tracking-wider flex items-center gap-1">
                                  <Coffee className="h-3 w-3" /> Recorded Breaks ({staff.breaks.length})
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  {staff.breaks.map((b, bIdx) => (
                                    <div key={b.id || bIdx} className="flex items-center justify-between p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-xs font-mono">
                                      <div className="flex items-center gap-2">
                                        <Coffee className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                                        <span>
                                          {formatTimeStr(b.startAt)} → {b.endAt ? formatTimeStr(b.endAt) : <span className="text-amber-400 animate-pulse font-bold">On Break Now</span>}
                                        </span>
                                      </div>
                                      <span className="font-bold text-amber-500">
                                        {formatMinutes(b.durationMinutes)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {staff.sessions.length === 0 ? (
                              <p className="text-xs text-muted-foreground italic">No sessions recorded today.</p>
                            ) : (
                              <div className="relative pl-6 space-y-3 border-l-2 border-primary/20">
                                {staff.sessions.map((session, idx) => (
                                  <div key={session.id} className="relative bg-accent/40 p-3 rounded-lg border border-border/50 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div className="absolute -left-[31px] top-3.5 h-3 w-3 rounded-full bg-primary ring-4 ring-background" />
                                    <div>
                                      <span className="font-semibold mr-2">Session {idx + 1}:</span>
                                      <span className="font-mono text-muted-foreground">
                                        Login: <strong className="text-foreground">{formatTimeStr(session.loginAt)}</strong>
                                      </span>
                                      <span className="mx-2 text-muted-foreground">•</span>
                                      <span className="font-mono text-muted-foreground">
                                        Logout:{' '}
                                        {session.logoutAt ? (
                                          <strong className="text-foreground">{formatTimeStr(session.logoutAt)}</strong>
                                        ) : (
                                          <Badge className="bg-emerald-500/20 text-emerald-500 border-none font-normal text-[10px]">
                                            Active
                                          </Badge>
                                        )}
                                      </span>
                                    </div>
                                    <div className="font-mono text-xs font-semibold text-primary">
                                      {formatMinutes(session.durationMinutes)}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-card rounded-lg border border-border/60 text-xs font-mono">
                              <div>
                                <span>First Login: </span>
                                <strong>{formatTimeStr(staff.firstLogin)}</strong>
                                {staff.firstLogout && (
                                  <>
                                    <span className="mx-2">|</span>
                                    <span>1st Logout: </span>
                                    <strong>{formatTimeStr(staff.firstLogout)}</strong>
                                  </>
                                )}
                              </div>
                              <div className="flex items-center gap-3">
                                <span>Work: <strong className="text-primary">{formatMinutes(staff.totalWorkingMinutes)}</strong></span>
                                <span>|</span>
                                <span>Total Break: <strong className="text-amber-500">{formatMinutes(staff.totalBreakMinutes)}</strong></span>
                              </div>
                            </div>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>
        )}
      </Tabs>

      {/* ═══ Mark Member Dialog ═══ */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark Member Attendance</DialogTitle>
          </DialogHeader>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by name, phone or member #..."
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              className="pl-10"
            />
          </div>
          <div className="max-h-64 overflow-y-auto space-y-1">
            {filteredMembers.map((m: any) => {
              const existingRecord = attendance.find((a: any) => a.member_id === m.id);
                const memberPhoto = normalizeImageSrc(m.photo_url);
                return (
                  <div key={m.id} className="flex items-center justify-between p-3 rounded-lg hover:bg-accent transition-colors">
                    <div className="flex items-center gap-3">
                      {memberPhoto ? (
                        <img
                          src={memberPhoto}
                          alt={m.full_name}
                          className="h-8 w-8 rounded-full object-cover border border-border shrink-0"
                          loading="lazy"
                        />
                      ) : (
                      <div className="h-8 w-8 rounded-full bg-primary/20 grid place-items-center text-xs font-semibold text-primary shrink-0">
                        {m.full_name.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-medium">{m.full_name}</p>
                        {!m.active && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 text-red-400 border-red-400/30">
                            Inactive
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">{m.phone}</p>
                      {m.member_number && (
                        <p className="text-xs font-mono text-muted-foreground/70"># {m.member_number}</p>
                      )}
                    </div>
                  </div>
                  {existingRecord ? (
                    <Badge variant="secondary" className="text-xs bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                      Already Marked
                    </Badge>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => markAttendance.mutate(m.id)}
                      disabled={markAttendance.isPending}
                      className={!m.active ? 'bg-amber-600 hover:bg-amber-700 text-white' : ''}
                    >
                      {!m.active ? 'Check In & Reactivate' : 'Check In'}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      {/* ═══ 1-Day Walk-in Dialog ═══ */}
      <Dialog open={oneDayDialogOpen} onOpenChange={(open) => {
        setOneDayDialogOpen(open);
        if (!open) { setOneDayName(''); setOneDayAmount(''); }
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-lg bg-amber-500/15 grid place-items-center">
                <Banknote className="h-4 w-4 text-amber-400" />
              </div>
              1-Day Walk-in Attendance
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Mark attendance for a walk-in visitor with a one-day fee payment.
            </p>

            {/* Name Field */}
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="oneday-name">
                Visitor Name <span className="text-red-400">*</span>
              </label>
              <div className="relative">
                <UserCheck className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  id="oneday-name"
                  placeholder="Enter visitor name"
                  value={oneDayName}
                  onChange={(e) => setOneDayName(e.target.value)}
                  className="pl-10"
                  onKeyDown={(e) => e.key === 'Enter' && handleOneDaySubmit()}
                />
              </div>
            </div>

            {/* Amount Field */}
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="oneday-amount">
                Amount Paid (PKR)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground font-mono">₨</span>
                <Input
                  id="oneday-amount"
                  type="number"
                  placeholder="e.g. 200"
                  value={oneDayAmount}
                  onChange={(e) => setOneDayAmount(e.target.value)}
                  className="pl-8"
                  min={0}
                  onKeyDown={(e) => e.key === 'Enter' && handleOneDaySubmit()}
                />
              </div>
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => setOneDayDialogOpen(false)}
              disabled={oneDaySubmitting}
            >
              Cancel
            </Button>
            <Button
              className="flex-1 bg-amber-500 hover:bg-amber-600 text-white"
              onClick={handleOneDaySubmit}
              disabled={oneDaySubmitting || !oneDayName.trim()}
            >
              {oneDaySubmitting ? (
                <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Marking...</>
              ) : (
                <><CheckCircle className="h-4 w-4 mr-2" /> Mark Attended</>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ═══ Full Photo Preview Dialog ═══ */}
      <PhotoPreviewDialog
        open={photoPreview.open}
        onOpenChange={(open) => setPhotoPreview((prev) => ({ ...prev, open }))}
        photoUrl={photoPreview.photoUrl}
        title={photoPreview.title}
        subtitle={photoPreview.subtitle}
      />
    </div>
  );
}
