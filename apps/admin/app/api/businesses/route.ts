import { NextResponse } from "next/server";
import { z } from "zod";

import { attributeBusiness, createBusiness, listUserBusinesses, updateBusiness } from "@lobbystack/domain";
import { getAppDatabase, asApiResponse, readJson, requireApiSession, requireOperatorBusiness } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

// Strict, so a request can never name the user or business it acts as.
const updateSchema = z.object({
  name: z.string().trim().min(1).exactOptional(),
  timezone: z.string().trim().min(1).exactOptional(),
  businessType: z.string().trim().min(1).exactOptional(),
  defaultLocale: z.string().trim().min(1).exactOptional(),
  websiteUrl: z.string().nullable().exactOptional(),
}).strict();

export async function GET(request: Request) {
  try {
    const session = await requireApiSession(request);
    return NextResponse.json({ businesses: await listUserBusinesses(getAppDatabase().db, session.user.id) });
  } catch (error) {
    return asApiResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireApiSession(request);
    const body = (await readJson(request) ?? {}) as { name?: unknown; slug?: unknown; timezone?: unknown; businessType?: unknown; referralCode?: unknown };
    const filled = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
    if (!filled(body.name) || !filled(body.timezone) || !filled(body.businessType)) {
      return NextResponse.json({ error: "name, timezone, and businessType are required." }, { status: 400 });
    }
    if (body.slug !== undefined && (typeof body.slug !== "string" || !body.slug.trim())) {
      return NextResponse.json({ error: "slug must be a nonempty string when supplied." }, { status: 400 });
    }
    const context = createDomainContext();
    const created = await createBusiness(context, { userId: session.user.id, name: body.name, ...(body.slug !== undefined ? { slug: body.slug } : {}), timezone: body.timezone, businessType: body.businessType });
    // Attribute at creation, before the plan step can take a payment, so the
    // referrer earns commission on the first order too.
    if (typeof body.referralCode === "string" && body.referralCode) {
      await attributeBusiness(context, { businessId: created.businessId, referredUserId: session.user.id, referralCode: body.referralCode, source: "referral_link" });
    }
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return asApiResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "business_profile" });
    const body = updateSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Valid business details are required." }, { status: 400 });
    await updateBusiness(createDomainContext(), { ...body.data, userId: session.user.id, businessId });
    return NextResponse.json({ ok: true });
  } catch (error) { return asApiResponse(error); }
}
