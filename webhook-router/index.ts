/**
 * Webhook Router (Supabase Edge Function)
 *
 * Lightweight router that receives webhooks and fans out to multiple
 * destination Edge Functions. Returns immediately to prevent source timeout,
 * then processes destinations asynchronously.
 *
 * Use Case:
 * - SmartLead sends one webhook
 * - Router forwards to: Close CRM, Klaviyo, Slack, etc.
 * - Each destination processes independently
 *
 * Features:
 * - Immediate response (prevents timeout)
 * - Parallel destination processing
 * - Independent failure handling
 * - Health check endpoint
 * - Configurable destinations
 *
 * Deploy: supabase functions deploy webhook-router --no-verify-jwt
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// =============================================================================
// Configuration
// =============================================================================

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "https://YOUR_PROJECT.supabase.co";

// Destination Edge Functions - enable/disable as needed
const DESTINATIONS = [
  {
    name: "CRM Integration",
    url: `${SUPABASE_URL}/functions/v1/smartlead-crm-webhook`,
    enabled: true,
  },
  {
    name: "Email Marketing",
    url: `${SUPABASE_URL}/functions/v1/smartlead-klaviyo-webhook`,
    enabled: true,
  },
  {
    name: "Slack Notifications",
    url: `${SUPABASE_URL}/functions/v1/slack-notifier`,
    enabled: false,  // Example: disabled destination
  },
];

// =============================================================================
// Router Logic
// =============================================================================

interface ForwardResult {
  name: string;
  success: boolean;
  status?: number;
  error?: string;
}

async function forwardToDestination(
  destination: { name: string; url: string },
  payload: unknown,
  timestamp: string
): Promise<ForwardResult> {
  try {
    console.log(`[${timestamp}] Forwarding to ${destination.name}...`);

    const response = await fetch(destination.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const responseData = await response.json().catch(() => ({}));

    if (response.ok) {
      console.log(`[${timestamp}] ${destination.name}: Success`);
      return { name: destination.name, success: true, status: response.status };
    } else {
      console.error(`[${timestamp}] ${destination.name}: Failed (${response.status})`);
      return {
        name: destination.name,
        success: false,
        status: response.status,
        error: JSON.stringify(responseData),
      };
    }
  } catch (error) {
    console.error(`[${timestamp}] ${destination.name}: Error - ${error}`);
    return {
      name: destination.name,
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

async function processDestinationsAsync(
  payload: unknown,
  timestamp: string
): Promise<void> {
  const enabledDestinations = DESTINATIONS.filter((d) => d.enabled);

  console.log(`[${timestamp}] Processing ${enabledDestinations.length} destinations...`);

  // Fire all destinations in parallel
  const results = await Promise.allSettled(
    enabledDestinations.map((dest) => forwardToDestination(dest, payload, timestamp))
  );

  // Log summary
  const summary = results.map((r, i) => {
    if (r.status === "fulfilled") {
      return `${r.value.name}: ${r.value.success ? "OK" : "FAIL"}`;
    }
    return `${enabledDestinations[i].name}: REJECTED`;
  });

  console.log(`[${timestamp}] Router complete: ${summary.join(", ")}`);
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
        "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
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
        service: "webhook-router",
        destinations: DESTINATIONS.map((d) => ({
          name: d.name,
          enabled: d.enabled,
        })),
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
    const payload = await req.json();
    console.log(`[${timestamp}] Router received webhook:`, JSON.stringify(payload).substring(0, 500));

    // Basic validation
    if (!payload || !payload.event_type) {
      return new Response(
        JSON.stringify({ error: "Invalid payload", message: "Missing event_type" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const processingId = `router_${payload.webhook_id || "unknown"}_${timestamp}`;
    console.log(`[${timestamp}] Processing ID: ${processingId}`);

    // IMMEDIATE RESPONSE - Return quickly to prevent source timeout
    // Process destinations asynchronously after responding

    const asyncProcessing = processDestinationsAsync(payload, timestamp);

    // Catch any errors in async processing
    asyncProcessing.catch((error) => {
      console.error(`[${timestamp}] Async processing error:`, error);
    });

    // Wait briefly to allow destinations to start
    await new Promise((resolve) => setTimeout(resolve, 100));

    return new Response(
      JSON.stringify({
        success: true,
        message: "Webhook received - routing to destinations",
        processing_id: processingId,
        destinations: DESTINATIONS.filter((d) => d.enabled).map((d) => d.name),
        timestamp,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error(`[${timestamp}] Router error:`, error);

    return new Response(
      JSON.stringify({
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
