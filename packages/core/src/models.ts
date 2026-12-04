import { z } from "zod";

export const Id = z.string().trim().min(1).max(128);
export const Pence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const CivilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= (days[m - 1] ?? 0);
}, "Invalid civil date");
export const Coverage = z.enum(["covered", "conditional", "excluded", "unknown"]);
export const Frequency = z.enum(["weekly", "monthly", "quarterly", "annual", "one-off"]);
export const Category = z.enum([
  "home", "life", "health", "vehicle", "utilities", "broadband", "mobile", "banking", "employment",
  "warranty", "mortgage", "travel", "pet", "gadget", "boiler", "subscription", "loan", "car_finance",
  "credit_card", "pension", "council_tax", "water", "other", "custom",
]);

// Controlled vocabulary (M1). Coverage events share one id set so that overlaps
// across agreements are found; values are validated against the field's type.
type FieldKind = "coverage" | "money" | "date";
const coverageEvents: Record<string, string> = {
  boiler_breakdown: "Boiler breaks down", boiler_service: "Annual boiler service", central_heating: "Central heating repairs",
  plumbing_drains: "Plumbing and drains", home_emergency: "Home emergency", accidental_damage: "Accidental damage at home",
  fire: "Fire", flood: "Flood", storm_damage: "Storm damage", water_damage: "Escape of water", theft: "Theft from home",
  personal_possessions: "Belongings away from home", phone_theft: "Phone lost or stolen", phone_damage: "Phone damaged",
  travel_medical: "Medical costs abroad", trip_cancellation: "Trip cancelled", lost_baggage: "Lost baggage",
  breakdown: "Vehicle breakdown", legal_expenses: "Legal expenses", liability: "Liability to others",
  death: "Death", critical_illness: "Serious illness", income_protection: "Unable to work", job_loss: "Job loss",
  death_in_service: "Death in service", dental: "Dental", optical: "Optical", hospital_cash: "Hospital stay",
  manufacturer_defect: "Product fault", pet_vet_fees: "Vet fees",
};
const moneyFields: Record<string, string> = {
  excess_pence: "Excess", premium_monthly_pence: "Monthly premium", premium_annual_pence: "Annual premium",
  contents_limit_pence: "Contents limit", sum_insured_pence: "Sum insured", limit_pence: "Claim limit",
  monthly_pence: "Monthly cost", annual_pence: "Annual cost", setup_fee_pence: "Setup fee", exit_fee_pence: "Exit fee",
};
const dateFields: Record<string, string> = {
  start_date: "Start date", end_date: "End date", renewal_date: "Renewal date", cancellation_date: "Cancellation date",
};
export const FieldRegistry: Readonly<Record<string, { label: string; kind: FieldKind; schema: z.ZodType }>> = Object.freeze({
  ...Object.fromEntries(Object.entries(coverageEvents).map(([id, label]) => [id, { label, kind: "coverage" as const, schema: Coverage }])),
  ...Object.fromEntries(Object.entries(moneyFields).map(([id, label]) => [id, { label, kind: "money" as const, schema: Pence }])),
  ...Object.fromEntries(Object.entries(dateFields).map(([id, label]) => [id, { label, kind: "date" as const, schema: CivilDate }])),
});
export const CoverageEvents: readonly string[] = Object.freeze(Object.keys(coverageEvents));
export const fieldLabel = (id: string) => FieldRegistry[id]?.label ?? id.replace(/_/g, " ");

export const Agreement = z.strictObject({
  id: Id, name: z.string().trim().min(1).max(200), provider: z.string().trim().min(1).max(200),
  category: Category, customCategory: z.string().trim().min(1).max(80).optional(),
  ownerId: Id.optional(), visibility: z.enum(["private", "household"]).optional(),
  // Policy, account or contract number, used to recognise the same agreement in later documents.
  reference: z.string().trim().min(1).max(100).optional(),
});
export const AgreementVersion = z.strictObject({
  id: Id, agreementId: Id,
  status: z.enum(["proposed", "accepted", "superseded", "cancelled", "expired", "unknown"]),
  startDate: CivilDate.optional(), endDate: CivilDate.optional(),
  monthlyPence: Pence.optional(), annualPence: Pence.optional(),
  amountPence: Pence.optional(), frequency: Frequency.optional(),
  // Who or what is protected (H5): a person, an asset, or "household".
  subject: Id.optional(),
  supersedesVersionId: Id.optional(), cancelledOn: CivilDate.optional(),
})
  .refine(v => !v.startDate || !v.endDate || v.startDate <= v.endDate, "End precedes start")
  .refine(v => v.status !== "accepted" || !!v.startDate, "Accepted versions require a start date")
  .refine(v => v.monthlyPence === undefined || v.annualPence === undefined || BigInt(v.monthlyPence) * 12n === BigInt(v.annualPence), "Inconsistent monthly and annual amounts")
  .refine(v => (v.amountPence === undefined) === (v.frequency === undefined), "Amount and frequency must be supplied together")
  .refine(v => !v.cancelledOn || (v.status === "cancelled" && (!v.endDate || v.endDate < v.cancelledOn)), "Invalid cancellation boundary");
export const Document = z.strictObject({
  id: Id, versionId: Id, title: z.string().trim().min(1).max(250),
  pageCount: z.number().int().positive().max(100000),
  type: z.enum(["quote", "application", "schedule", "wording", "renewal_offer", "amendment", "cancellation_confirmation", "other"]).optional(),
});
export const Evidence = z.strictObject({
  documentId: Id, page: z.number().int().positive().max(100000),
  quote: z.string().trim().min(1).max(10000),
});
const factBase = {
  id: Id, versionId: Id, field: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
  value: z.union([z.string().min(1).max(10000), z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.boolean()]),
  evidence: z.array(Evidence).max(100), supersedesFactId: Id.optional(), revision: z.number().int().positive().optional(),
};
export const Fact = z.discriminatedUnion("verification", [
  z.strictObject({ ...factBase, origin: z.enum(["ai", "manual"]), verification: z.literal("unconfirmed") }),
  z.strictObject({ ...factBase, origin: z.enum(["ai", "manual"]), verification: z.literal("confirmed"), reviewedBy: Id, reviewedOn: CivilDate, grounding: z.literal("quote_found").optional(), meaningConfirmed: z.literal(true).optional() }),
  z.strictObject({ ...factBase, origin: z.enum(["ai", "manual"]), verification: z.literal("rejected"), reviewedBy: Id, reviewedOn: CivilDate, rejectionReason: z.string().trim().min(1).max(2000).optional() }),
]).superRefine((f, ctx) => {
  // M2: a confirmed AI fact can only come from reviewFact (evidence checked, meaning confirmed).
  if (f.origin === "ai" && f.verification === "confirmed" && (!f.evidence.length || f.grounding !== "quote_found" || !f.meaningConfirmed))
    ctx.addIssue({ code: "custom", message: "AI confirmation requires evidence and meaning review" });
  const field = FieldRegistry[f.field];
  if (field && !field.schema.safeParse(f.value).success) ctx.addIssue({ code: "custom", message: "Incorrect value for " + f.field });
});
export const IncomingAiFact = z.strictObject({
  ...factBase, origin: z.literal("ai"), verification: z.literal("unconfirmed"),
  evidence: z.array(Evidence).min(1).max(100),
});
// M4: one extraction job covers one version; ids must be unique; no prose around the JSON.
export function parseAiFacts(raw: string, versionId: string) {
  const target = Id.parse(versionId), rows = z.array(IncomingAiFact).max(500).parse(JSON.parse(raw)), ids = new Set<string>();
  for (const f of rows) {
    if (f.versionId !== target) throw new Error("Fact outside the extraction version");
    if (ids.has(f.id)) throw new Error("Duplicate fact ID");
    ids.add(f.id); Fact.parse(f);
  }
  return rows;
}
export type Agreement = z.infer<typeof Agreement>;
export type AgreementVersion = z.infer<typeof AgreementVersion>;
export type Evidence = z.infer<typeof Evidence>;
export type Fact = z.infer<typeof Fact>;
export type Document = z.infer<typeof Document>;

// M3: corrections create a new unconfirmed revision that points at the reviewed original.
export function reviseFact(input: Fact, id: string, value: Fact["value"]): Fact {
  const f = Fact.parse(input);
  if (f.verification === "unconfirmed") throw new Error("Review original first");
  if (Id.parse(id) === f.id) throw new Error("Revision needs a new ID");
  return Fact.parse({ id, versionId: f.versionId, field: f.field, value, origin: "manual", verification: "unconfirmed", evidence: [], supersedesFactId: f.id, revision: (f.revision ?? 1) + 1 });
}
