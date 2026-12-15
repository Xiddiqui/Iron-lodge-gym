import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { normalizePeriod, shiftPeriod } from '@/lib/fee-periods';

export async function POST(request: Request) {
  const supabase = await createServerSupabaseClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profile?.role !== 'admin') {
    return NextResponse.json({ error: 'Only an admin can update a recorded payment' }, { status: 403 });
  }

  const body = await request.json();
  const feeId = String(body.feeId || '');
  const nextAmount = Number(body.amount);
  const nextPaid = Number(body.amountPaid);
  const nextDiscount = Number(body.discount ?? 0);

  if (!feeId || feeId.startsWith('v_')) {
    return NextResponse.json({ error: 'A saved fee record is required' }, { status: 400 });
  }
  if (!Number.isFinite(nextAmount) || nextAmount < 0) {
    return NextResponse.json({ error: 'Fee amount must be zero or more' }, { status: 400 });
  }
  if (!Number.isFinite(nextPaid) || nextPaid < 0) {
    return NextResponse.json({ error: 'Amount received must be zero or more' }, { status: 400 });
  }
  if (!Number.isFinite(nextDiscount) || nextDiscount < 0) {
    return NextResponse.json({ error: 'Discount must be zero or more' }, { status: 400 });
  }

  const { data: existing, error: fetchError } = await supabase
    .from('fee_records')
    .select('id, member_id, period_month, paid_at, payment_method, collected_by')
    .eq('id', feeId)
    .single();

  if (fetchError || !existing) {
    return NextResponse.json({ error: 'Payment record not found' }, { status: 404 });
  }

  const covered = nextPaid + nextDiscount;
  const hasPayment = nextPaid > 0 || nextDiscount > 0;
  const isPaid = nextAmount <= 0 ? hasPayment : covered >= nextAmount;

  // members.amount_paid is a second copy of what was paid for the registration plan.
  // Left unchanged, the fee reconcilers read it and mark this record paid again.
  const { data: member, error: memberError } = await supabase
    .from('members')
    .select('join_date, tenure_months')
    .eq('id', existing.member_id)
    .single();

  if (memberError || !member) {
    return NextResponse.json({ error: 'Member not found for this payment' }, { status: 404 });
  }

  const firstPeriod = normalizePeriod(member.join_date);
  const tenure = Math.max(1, Number(member.tenure_months) || 1);
  const lastPeriod = firstPeriod ? shiftPeriod(firstPeriod, tenure - 1) : '';
  const period = normalizePeriod(existing.period_month);

  if (firstPeriod && period >= firstPeriod && period <= lastPeriod) {
    const { data: planRecords, error: planError } = await supabase
      .from('fee_records')
      .select('id, amount_paid')
      .eq('member_id', existing.member_id)
      .gte('period_month', firstPeriod)
      .lt('period_month', shiftPeriod(lastPeriod, 1));

    if (planError) {
      return NextResponse.json({ error: planError.message }, { status: 500 });
    }

    const planPaid = (planRecords || []).reduce(
      (sum, record) => sum + (record.id === feeId ? nextPaid : Number(record.amount_paid) || 0),
      0
    );

    const { data: updatedMember, error: updateMemberError } = await supabase
      .from('members')
      .update({ amount_paid: planPaid })
      .eq('id', existing.member_id)
      .select('id')
      .single();

    if (updateMemberError || !updatedMember) {
      return NextResponse.json(
        { error: `Failed to update member payment: ${updateMemberError?.message || 'no row updated'}` },
        { status: 500 }
      );
    }
  }

  const { data, error } = await supabase
    .from('fee_records')
    .update({
      amount: nextAmount,
      amount_paid: nextPaid,
      discount: nextDiscount,
      paid: isPaid,
      paid_at: hasPayment ? (existing.paid_at || new Date().toISOString()) : null,
      payment_method: hasPayment ? (existing.payment_method || 'cash') : null,
      // Marks the record as set by a person, so the reconcilers leave it alone.
      collected_by: existing.collected_by || user.id,
    })
    .eq('id', feeId)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const remaining = Math.max(0, nextAmount - nextDiscount - nextPaid);
  return NextResponse.json({
    message: 'Payment updated',
    record: data,
    remaining,
  });
}
