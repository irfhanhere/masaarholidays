import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { recordPaymentCore, type RecordPaymentCoreInput } from "@/lib/documents/service";

export const dynamic = "force-dynamic";

async function verifyAdminAuth(): Promise<{ id: string; email: string } | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (!error && user) {
      return { id: user.id, email: user.email || "admin@masaarholidays.com" };
    }
  } catch {
    // ignore
  }

  if (process.env.NODE_ENV !== "production" && process.env.ALLOW_DEV_AUTH_BYPASS === "true") {
    return { id: "dev-admin", email: "admin@masaarholidays.com" };
  }

  return null;
}

const ALLOWED_METHODS = new Set(["bank_transfer", "cash", "card", "other"]);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await verifyAdminAuth();
    if (!admin) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Admin login required." },
        { status: 401 }
      );
    }

    const { id: invoiceId } = await params;
    if (!invoiceId) {
      return NextResponse.json(
        { success: false, error: "Missing invoice ID." },
        { status: 400 }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { success: false, error: "Invalid request payload." },
        { status: 400 }
      );
    }

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { success: false, error: "Payment amount must be greater than zero." },
        { status: 400 }
      );
    }

    const rawMethod = String(body.payment_method || "bank_transfer");
    const paymentMethod = (ALLOWED_METHODS.has(rawMethod) ? rawMethod : "other") as RecordPaymentCoreInput["payment_method"];

    const paymentDate = typeof body.payment_date === "string" && body.payment_date.trim()
      ? body.payment_date.trim()
      : new Date().toISOString().split("T")[0];

    const result = await recordPaymentCore(invoiceId, {
      amount,
      payment_method: paymentMethod,
      transaction_reference: typeof body.transaction_reference === "string" ? body.transaction_reference : undefined,
      payment_date: paymentDate,
      notes: typeof body.notes === "string" ? body.notes : undefined,
      recorded_by_email: admin.email,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error || "Failed to record payment." },
        { status: 400 }
      );
    }

    try {
      revalidatePath(`/admin/documents/invoices/${invoiceId}`);
      revalidatePath(`/admin/documents/invoices/${invoiceId}/record-payment`);
      revalidatePath("/admin/documents/invoices");
      revalidatePath("/admin/documents/receipts");
      revalidatePath("/admin/invoices");
      revalidatePath("/admin/receipts");
    } catch {
      // non-blocking cache revalidation
    }

    return NextResponse.json(result);
  } catch (err: any) {
    console.error("[api/admin/documents/[id]/record-payment] Error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Internal server error." },
      { status: 500 }
    );
  }
}
