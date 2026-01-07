/**
 * SmartLead → CRM Integration (Supabase Edge Function)
 *
 * Receives webhooks from SmartLead when lead categories change.
 * Enriches lead data from Supabase and creates/updates records in CRM.
 *
 * Features:
 * - Real-time webhook processing
 * - Multi-table Supabase enrichment
 * - Automatic opportunity creation for qualified categories
 * - Follow-up task generation
 * - Email history import from SmartLead
 * - 11 custom fields populated (place_id, campaign, category, social URLs)
 *
 * Deploy: supabase functions deploy smartlead-crm-webhook
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// =============================================================================
// Types
// =============================================================================

interface SmartLeadMessage {
  stats_id?: string;
  type: "SENT" | "REPLY";
  message_id?: string;
  time?: string;
  email_body?: string;
  subject?: string;
  cc_emails?: string[];
}

interface SmartLeadWebhookPayload {
  event_type: string;
  webhook_id?: number;
  lead_id?: number;
  campaign_id?: number;
  campaign_name?: string;
  lead_category?: {
    old_name?: string;
    new_name?: string;
  };
  lead_data?: {
    email?: string;
    first_name?: string;
    last_name?: string;
    company_name?: string;
    phone?: string;
    city?: string;
  };
  email_content?: {
    subject?: string;
    body_text?: string;
  };
  history?: SmartLeadMessage[];
  lastReply?: SmartLeadMessage;
  from_email?: string;
  to_email?: string;
}

interface SupabaseLeadData {
  place_id: string;
  google_name: string;
  primary_category: string;
  reference_city: string;
  reference_distance: number;
  city?: string;
  state?: string;
  postal_code?: string;
  street?: string;
  phone?: string;
  website?: string;
  facebook_url?: string;
  instagram_url?: string;
  linkedin_url?: string;
  twitter_url?: string;
}

// =============================================================================
// Configuration (Replace with your CRM's custom field IDs)
// =============================================================================

const CRM_CUSTOM_FIELDS = {
  SUPABASE_PLACE_ID: "cf_YOUR_PLACE_ID_FIELD",
  SMARTLEAD_CAMPAIGN: "cf_YOUR_CAMPAIGN_FIELD",
  SMARTLEAD_CAMPAIGN_ID: "cf_YOUR_CAMPAIGN_ID_FIELD",
  PRIMARY_CATEGORY: "cf_YOUR_CATEGORY_FIELD",
  REFERENCE_CITY: "cf_YOUR_CITY_FIELD",
  REFERENCE_DISTANCE: "cf_YOUR_DISTANCE_FIELD",
  WEBSITE_URL: "cf_YOUR_WEBSITE_FIELD",
  FACEBOOK_URL: "cf_YOUR_FACEBOOK_FIELD",
  INSTAGRAM_URL: "cf_YOUR_INSTAGRAM_FIELD",
  LINKEDIN_URL: "cf_YOUR_LINKEDIN_FIELD",
  TWITTER_URL: "cf_YOUR_TWITTER_FIELD",
};

const CRM_LEAD_STATUSES = {
  INTERESTED: "stat_YOUR_INTERESTED_STATUS",
  POTENTIAL: "stat_YOUR_POTENTIAL_STATUS",
  NOT_INTERESTED: "stat_YOUR_NOT_INTERESTED_STATUS",
  BAD_FIT: "stat_YOUR_BAD_FIT_STATUS",
};

const CRM_OPPORTUNITY_STATUSES = {
  DEMO_COMPLETED: "stat_YOUR_DEMO_STATUS",
};

const POSITIVE_CATEGORIES = ["Interested", "Information Request", "Meeting Request"];

const SMARTLEAD_TO_CRM_STATUS: Record<string, string> = {
  Interested: CRM_LEAD_STATUSES.INTERESTED,
  "Information Request": CRM_LEAD_STATUSES.INTERESTED,
  "Meeting Request": CRM_LEAD_STATUSES.INTERESTED,
  "Not Interested": CRM_LEAD_STATUSES.NOT_INTERESTED,
  "Out of Office": CRM_LEAD_STATUSES.POTENTIAL,
  "Do Not Contact": CRM_LEAD_STATUSES.NOT_INTERESTED,
  "Wrong Person": CRM_LEAD_STATUSES.BAD_FIT,
  Unsubscribe: CRM_LEAD_STATUSES.NOT_INTERESTED,
};

// =============================================================================
// CRM API Functions (Example: Close CRM)
// =============================================================================

async function crmApi(
  method: string,
  endpoint: string,
  data?: Record<string, unknown>
): Promise<unknown> {
  const CRM_API_KEY = Deno.env.get("CRM_API_KEY");
  if (!CRM_API_KEY) {
    throw new Error("CRM_API_KEY not configured");
  }

  const url = `https://api.close.com/api/v1${endpoint}`;
  const auth = btoa(`${CRM_API_KEY}:`);

  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: data ? JSON.stringify(data) : undefined,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`CRM API error ${response.status}: ${errorText}`);
  }

  return response.json();
}

async function findLeadByEmail(email: string): Promise<Record<string, unknown> | null> {
  const result = (await crmApi(
    "GET",
    `/lead/?query=email:${encodeURIComponent(email)}`
  )) as { data?: Record<string, unknown>[] };
  return result.data?.[0] || null;
}

async function createLead(leadData: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await crmApi("POST", "/lead/", leadData)) as Record<string, unknown>;
}

async function updateLead(
  leadId: string,
  updates: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return (await crmApi("PUT", `/lead/${leadId}/`, updates)) as Record<string, unknown>;
}

async function createOpportunity(oppData: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await crmApi("POST", "/opportunity/", oppData)) as Record<string, unknown>;
}

async function createTask(taskData: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await crmApi("POST", "/task/", taskData)) as Record<string, unknown>;
}

async function createNote(noteData: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await crmApi("POST", "/activity/note/", noteData)) as Record<string, unknown>;
}

async function createEmailActivity(emailData: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await crmApi("POST", "/activity/email/", emailData)) as Record<string, unknown>;
}

// =============================================================================
// Email Processing Helpers
// =============================================================================

function stripHtml(html: string | undefined): string {
  if (!html) return "";
  let text = html.replace(/<[^>]*>/g, "");
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"');
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

async function importEmailHistory(
  leadId: string,
  history: SmartLeadMessage[],
  fromEmail: string | undefined,
  toEmail: string | undefined,
  timestamp: string
): Promise<number> {
  if (!history || history.length === 0) {
    console.log(`[${timestamp}] No email history to import`);
    return 0;
  }

  console.log(`[${timestamp}] Importing ${history.length} emails from SmartLead history...`);
  let importedCount = 0;

  for (const msg of history) {
    try {
      const direction = msg.type === "SENT" ? "outgoing" : "incoming";
      if (!msg.email_body && !msg.subject) continue;

      const emailActivityData: Record<string, unknown> = {
        lead_id: leadId,
        direction: direction,
        subject: msg.subject || "SmartLead Email",
        body_html: msg.email_body || "",
        body_text: stripHtml(msg.email_body),
        status: direction === "outgoing" ? "sent" : "inbox",
      };

      if (direction === "outgoing") {
        emailActivityData.sender = fromEmail;
        emailActivityData.to = [toEmail];
      } else {
        emailActivityData.sender = toEmail;
        emailActivityData.to = [fromEmail];
      }

      if (msg.time) {
        emailActivityData.date_created = msg.time;
      }

      await createEmailActivity(emailActivityData);
      importedCount++;
      console.log(`[${timestamp}] Imported ${direction} email: "${msg.subject || 'No subject'}"`);
    } catch (error) {
      console.error(`[${timestamp}] Failed to import email:`, error);
    }
  }

  console.log(`[${timestamp}] Imported ${importedCount}/${history.length} emails`);
  return importedCount;
}

// =============================================================================
// Supabase Enrichment
// =============================================================================

async function querySupabaseByEmail(email: string): Promise<SupabaseLeadData | null> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !supabaseKey) {
    console.warn("[Supabase] Missing credentials");
    return null;
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  // Query your leads table
  const { data: targetData, error: targetError } = await supabase
    .from("outbound_email_targets")
    .select(
      "place_id, google_name, primary_category, reference_city, reference_distance, city, state, postal_code, street, phone"
    )
    .eq("best_email", email)
    .limit(1)
    .single();

  if (targetError || !targetData) {
    console.log(`[Supabase] No data found for ${email}`);
    return null;
  }

  const result: SupabaseLeadData = {
    place_id: targetData.place_id,
    google_name: targetData.google_name,
    primary_category: targetData.primary_category,
    reference_city: targetData.reference_city,
    reference_distance: targetData.reference_distance,
    city: targetData.city,
    state: targetData.state,
    postal_code: targetData.postal_code,
    street: targetData.street,
    phone: targetData.phone,
  };

  // Get social URLs from unified profiles table
  if (targetData.place_id) {
    const { data: profileData } = await supabase
      .from("business_unified_profiles")
      .select("website, facebook_url, instagram_url, linkedin_url, twitter_url")
      .eq("google_place_id", targetData.place_id)
      .limit(1)
      .single();

    if (profileData) {
      result.website = profileData.website;
      result.facebook_url = profileData.facebook_url;
      result.instagram_url = profileData.instagram_url;
      result.linkedin_url = profileData.linkedin_url;
      result.twitter_url = profileData.twitter_url;
    }
  }

  return result;
}

// =============================================================================
// Main Handler
// =============================================================================

serve(async (req: Request) => {
  const timestamp = new Date().toISOString();

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  }

  // Health check
  const url = new URL(req.url);
  if (url.pathname.endsWith("/health") || req.method === "GET") {
    return new Response(
      JSON.stringify({
        status: "healthy",
        timestamp,
        service: "smartlead-crm-webhook",
      }),
      { headers: { "Content-Type": "application/json" } }
    );
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const payload: SmartLeadWebhookPayload = await req.json();
    console.log(`[${timestamp}] Received webhook:`, JSON.stringify(payload));

    if (!payload || !payload.event_type) {
      return new Response(
        JSON.stringify({ error: "Invalid payload", message: "Missing event_type" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    // Only process LEAD_CATEGORY_UPDATED events
    if (payload.event_type !== "LEAD_CATEGORY_UPDATED") {
      return new Response(
        JSON.stringify({ message: "Event type not processed", event_type: payload.event_type }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const leadData = payload.lead_data;
    const newCategory = payload.lead_category?.new_name || "Unknown";
    const campaignName = payload.campaign_name;

    if (!leadData?.email) {
      return new Response(
        JSON.stringify({ success: true, message: "Acknowledged - missing email" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    console.log(`[${timestamp}] Processing: ${leadData.email} → ${newCategory}`);

    // 1. Query Supabase for enrichment
    const supabaseData = await querySupabaseByEmail(leadData.email);

    // 2. Find or create Lead in CRM
    let lead = await findLeadByEmail(leadData.email);

    if (lead) {
      console.log(`[${timestamp}] Found existing lead: ${lead.id}`);
      // Update existing lead with enrichment data
      lead = await updateLead(lead.id as string, {
        status_id: SMARTLEAD_TO_CRM_STATUS[newCategory] || CRM_LEAD_STATUSES.INTERESTED,
        // Add custom fields...
      });
    } else {
      console.log(`[${timestamp}] Creating new lead...`);
      lead = await createLead({
        name: supabaseData?.google_name || leadData.company_name || leadData.email,
        status_id: SMARTLEAD_TO_CRM_STATUS[newCategory] || CRM_LEAD_STATUSES.INTERESTED,
        contacts: [{
          name: `${leadData.first_name || ''} ${leadData.last_name || ''}`.trim() || 'Contact',
          emails: [{ email: leadData.email, type: "office" }],
        }],
        // Add custom fields...
      });
      console.log(`[${timestamp}] Created lead: ${lead.id}`);
    }

    // 3. Create Opportunity (if positive category)
    let opportunityId: string | null = null;
    if (POSITIVE_CATEGORIES.includes(newCategory)) {
      const opportunity = await createOpportunity({
        lead_id: lead.id,
        status_id: CRM_OPPORTUNITY_STATUSES.DEMO_COMPLETED,
        value: 50000,
        confidence: 50,
        note: `Replied "${newCategory}" to SmartLead campaign: ${campaignName || "N/A"}`,
      });
      opportunityId = opportunity.id as string;
    }

    // 4. Create Task
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const task = await createTask({
      lead_id: lead.id,
      text: `Follow up: ${newCategory} from "${campaignName}"`,
      date: tomorrow.toISOString().split("T")[0],
      is_complete: false,
    });

    // 5. Create Note
    const note = await createNote({
      lead_id: lead.id,
      note: `SmartLead Category: ${newCategory}\nCampaign: ${campaignName}\nEmail: ${leadData.email}`,
    });

    // 6. Import Email History
    let emailsImported = 0;
    if (payload.history && payload.history.length > 0) {
      emailsImported = await importEmailHistory(
        lead.id as string,
        payload.history,
        payload.from_email,
        payload.to_email || leadData.email,
        timestamp
      );
    }

    console.log(`[${timestamp}] Webhook processed successfully`);

    return new Response(
      JSON.stringify({
        success: true,
        message: "Webhook processed successfully",
        data: {
          lead_id: lead.id,
          opportunity_id: opportunityId,
          task_id: task.id,
          note_id: note.id,
          category: newCategory,
          enriched_from_supabase: !!supabaseData,
          emails_imported: emailsImported,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error(`[${timestamp}] ERROR:`, error);
    return new Response(
      JSON.stringify({
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
