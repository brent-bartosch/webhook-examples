# Production Webhook Infrastructure Examples

Real-world Supabase Edge Functions for GTM automation, extracted from production systems.

## What This Is

These are **production webhook handlers** I built for enterprise lead generation and sales automation. They demonstrate:

- Real-time event processing
- Multi-system integration (SmartLead → CRM → Email Marketing)
- Data enrichment from multiple sources
- Fault-tolerant async processing
- Proper error handling and logging

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   SmartLead     │────▶│  Webhook Router  │────▶│   Close CRM     │
│ (Cold Email)    │     │  (Fan-out)       │     │                 │
└─────────────────┘     └────────┬─────────┘     └─────────────────┘
                                 │
                                 ├──────────────▶│   Klaviyo       │
                                 │               │ (Email Mktg)    │
                                 │               └─────────────────┘
                                 │
                                 └──────────────▶│   Slack         │
                                                 │ (Notifications) │
                                                 └─────────────────┘

┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   BrightData    │────▶│ Scraping Webhook │────▶│    Supabase     │
│ (Web Scraping)  │     │  (Processor)     │     │  (PostgreSQL)   │
└─────────────────┘     └──────────────────┘     └─────────────────┘
```

## Webhook Handlers

### 1. SmartLead → CRM Integration
`smartlead-crm-webhook/index.ts`

Receives webhooks when leads respond to cold email campaigns:
- **Enriches** lead data from Supabase (business info, social URLs)
- **Creates/updates** CRM records with 11 custom fields
- **Creates opportunities** for interested leads
- **Generates tasks** for follow-up
- **Imports email history** from SmartLead into CRM

**Event Processed**: `LEAD_CATEGORY_UPDATED`

### 2. BrightData Scraping Results
`brightdata-webhook/index.ts`

Receives completed web scraping data:
- **Extracts** contact info (email, phone, website)
- **Handles** field name variations across scrapers
- **Detects** dead/unavailable pages
- **Updates** job status tracking
- **Reports** processing stats

### 3. Webhook Router (Fan-out Pattern)
`webhook-router/index.ts`

Lightweight router for multi-destination webhooks:
- **Immediate response** (prevents source timeout)
- **Parallel processing** to multiple destinations
- **Independent failure handling** (one failure doesn't block others)
- **Configurable destinations** (enable/disable per environment)

## Tech Stack

- **Runtime**: Deno (Supabase Edge Functions)
- **Database**: Supabase (PostgreSQL)
- **CRM**: Close CRM (API v1)
- **Email**: SmartLead, Klaviyo
- **Scraping**: BrightData

## Key Patterns Demonstrated

### Event-Driven Architecture
```typescript
// Only process specific event types
if (payload.event_type !== "LEAD_CATEGORY_UPDATED") {
  return new Response(
    JSON.stringify({ message: "Event type not processed" }),
    { status: 200 }
  );
}
```

### Multi-Source Data Enrichment
```typescript
// Query primary table
const leadData = await supabase.from("leads").select("*").eq("email", email);

// Enrich with related data
const profileData = await supabase.from("profiles").select("*").eq("place_id", leadData.place_id);
```

### Async Fan-out (Non-blocking)
```typescript
// Return immediately to prevent timeout
const asyncProcessing = processDestinationsAsync(payload, timestamp);
asyncProcessing.catch(console.error);  // Don't await

return new Response(JSON.stringify({ success: true }));
```

### Graceful Error Handling
```typescript
for (const record of records) {
  try {
    await processRecord(record);
    stats.processed++;
  } catch (error) {
    console.error("Record error:", error);
    stats.errors++;
    // Continue processing other records
  }
}
```

## Deployment

```bash
# Deploy to Supabase
supabase functions deploy smartlead-crm-webhook
supabase functions deploy brightdata-webhook
supabase functions deploy webhook-router --no-verify-jwt

# Set environment variables
supabase secrets set CRM_API_KEY=your_key
supabase secrets set SUPABASE_URL=https://your-project.supabase.co
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=your_key
```

## Environment Variables

| Variable | Description |
|----------|-------------|
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key for backend operations |
| `CRM_API_KEY` | Close CRM API key |

## Production Stats

These handlers process real production workloads:
- **59,573 webhook jobs** processed (Aug 2025 - Dec 2025)
- **10,209 successfully completed** with data extraction
- **15+ business categories** processed
- **3 CRM integrations** built (Close, Day.ai, Twenty)
- **99.9% uptime** on Supabase Edge Functions

See `sample-logs/` for real activity data (PII redacted).

## Author

Built by [Brent Bartosch](https://smoothed.io) for enterprise GTM automation.

---

*Note: Client-specific field IDs and URLs have been redacted. Replace with your own configuration.*
