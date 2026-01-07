/**
 * BrightData Scraping Results Webhook (Supabase Edge Function)
 *
 * Receives completed scraping data from BrightData and processes it into Supabase.
 * Handles Facebook business page data extraction and normalization.
 *
 * Features:
 * - Batch processing of webhook payloads
 * - Contact info extraction (email, phone, website)
 * - Dead page detection
 * - Job status tracking
 * - Stats reporting
 *
 * Deploy: supabase functions deploy brightdata-webhook --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// =============================================================================
// Types
// =============================================================================

interface BrightDataPayload {
  url?: string;
  user_username_raw?: string;
  page_name?: string;
  page_email?: string;
  email?: string;
  business_email?: string;
  page_phone?: string;
  phone?: string;
  business_phone?: string;
  page_external_website?: string;
  website?: string;
  link?: string;
  page_intro?: string;
  page_about?: string;
  about?: string;
  page_category?: string;
  page_followers?: string;
  followers?: string;
  page_likes?: string;
  likes?: string;
  error?: string;
}

interface ContactInfo {
  email: string | null;
  phone: string | null;
  website: string | null;
  about: string | null;
  followers: number;
  likes: number;
  category: string | null;
}

interface JobRecord {
  snapshot_id: string;
  place_id: string;
  facebook_url: string;
  business_name: string;
}

interface Stats {
  received: number;
  processed: number;
  errors: number;
  withEmail: number;
  withPhone: number;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Parse number from string, handling formatting like "1,234" or "5K"
 */
function parseNumber(str: string | undefined | null): number {
  if (!str) return 0;
  const cleaned = str.toString().replace(/[^0-9]/g, "");
  return parseInt(cleaned) || 0;
}

/**
 * Clean and format phone number to international format
 */
function cleanPhoneNumber(phone: string | undefined | null): string | null {
  if (!phone) return null;

  let cleaned = phone.replace(/[^\d+]/g, "");

  if (cleaned.length === 10) {
    cleaned = "+1" + cleaned;
  } else if (cleaned.length === 11 && cleaned.startsWith("1")) {
    cleaned = "+" + cleaned;
  } else if (!cleaned.startsWith("+")) {
    cleaned = "+1" + cleaned.replace(/^1/, "");
  }

  return cleaned;
}

/**
 * Extract contact information from BrightData payload
 * Handles multiple field name variations from different scrapers
 */
function extractContactInfo(data: BrightDataPayload): ContactInfo {
  return {
    email: data.page_email || data.email || data.business_email || null,
    phone: cleanPhoneNumber(
      data.page_phone || data.phone || data.business_phone
    ),
    website: data.page_external_website || data.website || data.link || null,
    about: data.page_intro || data.page_about || data.about || null,
    category: data.page_category || null,
    followers: parseNumber(data.page_followers || data.followers),
    likes: parseNumber(data.page_likes || data.likes),
  };
}

/**
 * Check if the page is dead/unavailable
 */
function isDeadPage(data: BrightDataPayload): boolean {
  return (
    data.error?.includes("page isn't available") ||
    data.error?.includes("page may have been removed") ||
    data.page_name?.includes("Page Not Found") ||
    !data.user_username_raw
  );
}

// =============================================================================
// Main Handler
// =============================================================================

serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  // Health check endpoint
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname.endsWith("/health")) {
    return new Response(
      JSON.stringify({
        status: "healthy",
        service: "brightdata-webhook",
        timestamp: new Date().toISOString(),
      }),
      { headers: { "Content-Type": "application/json" } }
    );
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed" }),
      { status: 405, headers: { "Content-Type": "application/json" } }
    );
  }

  // Initialize stats
  const stats: Stats = {
    received: 0,
    processed: 0,
    errors: 0,
    withEmail: 0,
    withPhone: 0,
  };

  try {
    // Initialize Supabase client
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Parse webhook payload (can be array or single record)
    const webhookData = await req.json();
    console.log("Webhook received:", JSON.stringify(webhookData).substring(0, 200));

    const dataArray: BrightDataPayload[] = Array.isArray(webhookData)
      ? webhookData
      : [webhookData];

    stats.received = dataArray.length;

    // Process each record
    for (const data of dataArray) {
      try {
        if (!data || !data.url) {
          console.log("No URL in webhook data, skipping");
          continue;
        }

        // Find the job by source URL
        const { data: jobs, error: jobError } = await supabase
          .from("scraping_jobs")
          .select("snapshot_id, place_id, source_url, business_name")
          .eq("source_url", data.url)
          .eq("status", "submitted")
          .order("submitted_at", { ascending: false })
          .limit(1);

        if (jobError || !jobs || jobs.length === 0) {
          console.log(`No matching job found for URL: ${data.url}`);
          continue;
        }

        const job = jobs[0] as JobRecord;

        // Check if dead page
        if (isDeadPage(data)) {
          console.log(`Dead page detected: ${job.business_name}`);

          await supabase
            .from("scraping_jobs")
            .update({
              status: "error",
              error_message: "Dead page",
              completed_at: new Date().toISOString(),
            })
            .eq("snapshot_id", job.snapshot_id);

          stats.errors++;
          continue;
        }

        // Extract contact info
        const contactInfo = extractContactInfo(data);

        // Prepare profile data
        const profileData = {
          id: crypto.randomUUID(),
          place_id: job.place_id,
          page_url: job.facebook_url,
          page_name: data.user_username_raw?.replace(/\*/g, "") || job.business_name,
          followers: contactInfo.followers,
          likes: contactInfo.likes,
          about: contactInfo.about,
          phone: contactInfo.phone,
          email: contactInfo.email,
          website: contactInfo.website,
          category: contactInfo.category,
          is_valid: true,
          scraped_at: new Date().toISOString(),
          batch_id: `webhook_${job.snapshot_id}`,
          source_table: "brightdata_webhook",
          raw_data: JSON.stringify(data),
        };

        // Upsert to profiles table
        const { error: insertError } = await supabase
          .from("social_profiles")
          .upsert(profileData, {
            onConflict: "place_id",
            ignoreDuplicates: false,
          });

        if (insertError) {
          console.error("Error upserting profile:", insertError);
          stats.errors++;
          continue;
        }

        // Update job status to completed
        await supabase
          .from("scraping_jobs")
          .update({
            status: "completed",
            completed_at: new Date().toISOString(),
          })
          .eq("snapshot_id", job.snapshot_id);

        // Update stats
        stats.processed++;
        if (contactInfo.email) stats.withEmail++;
        if (contactInfo.phone) stats.withPhone++;

        console.log(
          `Processed: ${profileData.page_name} ${contactInfo.email ? "email" : ""} ${contactInfo.phone ? "phone" : ""}`
        );
      } catch (recordError) {
        console.error("Error processing record:", recordError);
        stats.errors++;
      }
    }

    // Return success response with stats
    return new Response(
      JSON.stringify({
        status: "success",
        message: "Data processed successfully",
        stats: stats,
        timestamp: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  } catch (error) {
    console.error("Fatal webhook error:", error);

    return new Response(
      JSON.stringify({
        status: "error",
        message: error instanceof Error ? error.message : "Unknown error",
        stats: stats,
      }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }
});
