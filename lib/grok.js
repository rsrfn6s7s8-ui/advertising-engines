'use strict';
// Grok (xAI) ad + Meta campaign generator. Uses the xAI API key saved in Settings.
const fs = require('fs');
const path = require('path');
const { UPLOAD_DIR } = require('./db');

const SYSTEM = `You are an expert Meta (Facebook + Instagram) ads strategist and direct-response copywriter working for the agency "Advertising Engines".
Given a local/small business, produce a ready-to-launch Meta Ads campaign plan plus ad creatives.
Follow Meta advertising policies (no personal-attribute targeting language like "Are you overweight?", no exaggerated claims).
Respond ONLY with a single JSON object, no markdown fences, using exactly this shape:
{
  "campaign_name": string,
  "objective": one of "Awareness" | "Traffic" | "Engagement" | "Leads" | "App promotion" | "Sales",
  "objective_reason": string,
  "audience": { "locations": string[], "radius": string, "age_min": number, "age_max": number, "genders": string, "interests": string[], "behaviors": string[], "custom_audience_ideas": string[] },
  "placements": string[],
  "budget": { "daily_suggested_usd": number, "duration_days": number, "notes": string },
  "ad_sets": [ { "name": string, "audience_focus": string, "budget_share_percent": number } ],
  "ads": [ { "name": string, "primary_text": string, "headline": string, "description": string, "call_to_action": string, "creative_direction": string } ],
  "hashtags": string[],
  "tips": string[]
}
Write 3 to 5 ads with different angles (offer, social proof, problem/solution, local pride, urgency). Headlines max 40 characters, descriptions max 30 characters, primary text 1-3 short paragraphs with a couple of emojis where natural. call_to_action must be a Meta CTA button label such as "Learn More", "Shop Now", "Book Now", "Call Now", "Get Offer", "Sign Up", "Contact Us", "Send Message", "Get Directions".`;

function extractJson(text) {
  const cleaned = String(text).replace(/```json|```/g, '');
  const start = cleaned.indexOf('{'); const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Grok did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function generateCampaign(settings, input, photos) {
  if (!settings.xai_api_key) throw new Error('Grok is not connected. Add your xAI API key in Settings → AI / Grok.');
  const lines = [
    `Business name: ${input.business_name}`,
    `Description: ${input.description || 'n/a'}`,
    input.address ? `Address / area: ${input.address}` : '',
    input.offering ? `Offers: ${input.offering}` : '',
    input.location ? `Target location: ${input.location}` : '',
    input.goal ? `Campaign goal: ${input.goal}` : '',
    input.budget ? `Budget guidance: ${input.budget}` : '',
    `Number of business photos available for creatives: ${photos.length}`,
    settings.grok_extra_instructions ? `Agency instructions: ${settings.grok_extra_instructions}` : '',
  ].filter(Boolean).join('\n');

  const content = [{ type: 'text', text: lines }];
  if (settings.grok_send_photos) {
    for (const p of photos.slice(0, 4)) {
      try {
        const b64 = fs.readFileSync(path.join(UPLOAD_DIR, p.filename)).toString('base64');
        content.push({ type: 'image_url', image_url: { url: `data:${p.mime};base64,${b64}` } });
      } catch { /* skip missing */ }
    }
  }
  const r = await fetch('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.xai_api_key}` },
    body: JSON.stringify({
      model: settings.xai_model || 'grok-4',
      temperature: 0.8,
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: content.length === 1 ? lines : content }],
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || data?.error || `xAI API error (${r.status})`);
  const text = data?.choices?.[0]?.message?.content || '';
  return { raw: text, json: extractJson(text) };
}

async function testKey(settings) {
  const r = await fetch('https://api.x.ai/v1/models', { headers: { Authorization: `Bearer ${settings.xai_api_key}` } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || data?.error || `xAI API error (${r.status})`);
  return (data.data || []).map(m => m.id);
}

module.exports = { generateCampaign, testKey };
