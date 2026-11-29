import type { MatchResult, SavedCriteria } from '../../shared/types';
import { UW_CAMPUS_ANCHORS, UW_MICRO_ZONES } from '../../shared/uwGeo';
import { escapeHtml, sanitizeHttpUrl } from '../crypto';

export interface MagicLinkEmailContent {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export function renderMagicLinkEmail(params: {
  appName: string;
  verifyUrl: string;
  expiresMinutes: number;
}): MagicLinkEmailContent {
  const safeUrl = sanitizeHttpUrl(params.verifyUrl) ?? '#';
  const subject = `[${params.appName}] Sign in to your housing alerts`;

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#4b2e83;padding:20px 24px;color:#ffffff;">
        <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;">${escapeHtml(params.appName)}</div>
        <div style="font-size:13px;color:#e9d5ff;margin-top:4px;">University of Washington Seattle · Direct Housing Alerts</div>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Sign in to your account</h1>
        <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#334155;">
          Click the button below to verify your email and configure your UW Seattle housing criteria. This single-use link expires in ${params.expiresMinutes} minutes.
        </p>
        <p style="margin:0 0 24px;">
          <a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#4b2e83;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:8px;">
            Verify &amp; Sign In
          </a>
        </p>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;word-break:break-all;">
          If the button doesn&apos;t work, paste this link into your browser:<br>
          ${escapeHtml(safeUrl)}
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `${params.appName} — Sign In`,
    '',
    `Open this single-use link to sign in (expires in ${params.expiresMinutes} minutes):`,
    safeUrl,
    '',
    'If you did not request this link, you can safely ignore this email.',
  ].join('\n');

  return { subject, html, text, headers: {} };
}

export interface DigestEmailParams {
  appName: string;
  modeLabel: 'Initial Alert' | 'New Properties Found (Simulated)' | 'Daily Digest';
  matches: MatchResult[];
  heldBackCount: number;
  criteria: SavedCriteria;
  unsubscribeUrl: string;
  pauseUrl: string;
  muteUrlByBuildingId: Record<string, string>;
  manageUrl: string;
}

export interface RenderedDigestEmail {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

function formatRent(m: MatchResult): string {
  const { rent_min, rent_max, pricing_basis } = m.listing;
  const suffix = pricing_basis === 'per_bed' ? '/bed' : '/mo';
  if (m.effectiveRent == null) return 'Call for pricing';
  if (rent_min != null && rent_max != null && rent_max > rent_min) {
    return `$${rent_min.toLocaleString('en-US')}–$${rent_max.toLocaleString('en-US')}${suffix}`;
  }
  return `$${m.effectiveRent.toLocaleString('en-US')}${suffix}`;
}

function formatHousingBadge(type: string): string {
  const map: Record<string, string> = {
    micro_studio: 'Micro-Studio',
    studio: 'Studio',
    '1br': '1 BR',
    '2br': '2 BR',
    '3br': '3 BR',
    '4br_plus': '4+ BR',
    private_room_shared: 'Private Room / Co-Living',
    house: 'House',
  };
  return map[type] ?? type;
}

function renderListingCardHtml(
  m: MatchResult,
  muteUrl: string | undefined,
): string {
  const safeListingUrl = sanitizeHttpUrl(m.listing.primary_url) ?? '#';
  const safeMuteUrl = muteUrl ? sanitizeHttpUrl(muteUrl) : null;
  const zoneLabel = UW_MICRO_ZONES[m.listing.micro_zone]?.label ?? m.listing.micro_zone;
  const rentStr = formatRent(m);
  const pricingTag = m.listing.pricing_basis === 'per_bed' ? 'Per-Bed' : 'Whole Unit';
  const tierColor = m.tier === 'exact' ? '#15803d' : '#b45309';
  const tierBg = m.tier === 'exact' ? '#dcfce7' : '#fef3c7';
  const tierLabel = m.tier === 'exact' ? 'Exact Match' : 'Likely Match';

  const specs: string[] = [formatHousingBadge(m.listing.housing_type), pricingTag];
  if (m.listing.beds_min != null && m.listing.beds_min > 0) {
    specs.push(`${m.listing.beds_min} bd`);
  }
  if (m.listing.baths_min != null) {
    specs.push(`${m.listing.baths_min} ba`);
  }
  if (m.listing.sqft_min != null) {
    specs.push(`${m.listing.sqft_min.toLocaleString('en-US')} sqft`);
  }
  if (m.listing.available_date) {
    specs.push(`Avail ${m.listing.available_date}`);
  }

  const unknownNote =
    m.unknownSignals.length > 0
      ? `<div style="margin-top:6px;font-size:12px;color:#92400e;">Not specified by source: ${escapeHtml(m.unknownSignals.join(', '))}</div>`
      : '';

  return `
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:14px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff;">
    <tr>
      <td style="padding:16px;">
        <div style="margin-bottom:6px;">
          <span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${tierBg};color:${tierColor};">${tierLabel}</span>
          <span style="display:inline-block;margin-left:6px;font-size:12px;color:#64748b;">${escapeHtml(zoneLabel)}</span>
        </div>
        <div style="font-size:16px;font-weight:700;color:#0f172a;margin-bottom:4px;">
          <a href="${escapeHtml(safeListingUrl)}" style="color:#4b2e83;text-decoration:none;">${escapeHtml(m.listing.title)}</a>
        </div>
        <div style="font-size:13px;color:#475569;margin-bottom:8px;">
          ${escapeHtml(m.listing.normalized_address)} · ${m.distanceMiles.toFixed(2)} mi (~${m.walkMinsEst} min walk)
        </div>
        <div style="font-size:17px;font-weight:700;color:#0f172a;margin-bottom:6px;">
          ${escapeHtml(rentStr)}
        </div>
        <div style="font-size:12px;color:#334155;">
          ${escapeHtml(specs.join(' · '))}
        </div>
        ${unknownNote}
        <div style="margin-top:12px;font-size:13px;">
          <a href="${escapeHtml(safeListingUrl)}" style="display:inline-block;background:#4b2e83;color:#ffffff;text-decoration:none;font-weight:600;padding:8px 14px;border-radius:6px;">View Direct Listing</a>
          ${
            safeMuteUrl
              ? `<a href="${escapeHtml(safeMuteUrl)}" style="margin-left:12px;color:#64748b;text-decoration:underline;font-size:12px;">Mute this building</a>`
              : ''
          }
        </div>
      </td>
    </tr>
  </table>`;
}

export function renderDigestEmail(params: DigestEmailParams): RenderedDigestEmail {
  const anchor = UW_CAMPUS_ANCHORS[params.criteria.campus_anchor] ?? UW_CAMPUS_ANCHORS.red_square;
  const pricedMatches = params.matches.filter((m) => m.effectiveRent != null);
  const lowestRent =
    pricedMatches.length > 0
      ? Math.min(...pricedMatches.map((m) => m.effectiveRent!))
      : null;

  const countWord = params.matches.length === 1 ? '1 new match' : `${params.matches.length} new matches`;
  const priceTag =
    lowestRent != null
      ? ` (from $${lowestRent.toLocaleString('en-US')}${params.criteria.pricing_mode === 'per_bed' ? '/bed' : '/mo'})`
      : '';
  const subject = `[UW Housing] ${countWord} near ${anchor.label.split(' (')[0]}${priceTag}`;

  const exactMatches = params.matches.filter((m) => m.tier === 'exact');
  const likelyMatches = params.matches.filter((m) => m.tier === 'likely');

  const safeUnsub = sanitizeHttpUrl(params.unsubscribeUrl) ?? '#';
  const safePause = sanitizeHttpUrl(params.pauseUrl) ?? '#';
  const safeManage = sanitizeHttpUrl(params.manageUrl) ?? '#';

  const modeBadge =
    params.criteria.pricing_mode === 'per_bed' ? 'Per-Bed / Co-Living' : 'Whole Unit';

  const heldBackBanner =
    params.heldBackCount > 0
      ? `<div style="margin:0 0 16px;padding:12px 14px;border-radius:8px;background:#f5f3ff;border:1px solid #ddd6fe;font-size:13px;color:#4c1d95;">
          <strong>Staged Testing Mode:</strong> Showing ${params.matches.length} real matches now · <strong>${params.heldBackCount} additional matching properties</strong> are held back for your next incremental test alert.
        </div>`
      : '';

  const exactSection =
    exactMatches.length > 0
      ? `<h2 style="margin:0 0 10px;font-size:15px;color:#15803d;">Exact Matches (${exactMatches.length})</h2>
         ${exactMatches.map((m) => renderListingCardHtml(m, params.muteUrlByBuildingId[m.listing.building_id])).join('')}`
      : '';

  const likelySection =
    likelyMatches.length > 0
      ? `<h2 style="margin:18px 0 10px;font-size:15px;color:#b45309;">Likely Matches — Missing Some Metadata (${likelyMatches.length})</h2>
         ${likelyMatches.map((m) => renderListingCardHtml(m, params.muteUrlByBuildingId[m.listing.building_id])).join('')}`
      : '';

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:16px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;">
    <tr>
      <td style="background:#4b2e83;padding:20px 24px;border-radius:12px 12px 0 0;color:#ffffff;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:#e9d5ff;">${escapeHtml(params.modeLabel)} · ${escapeHtml(modeBadge)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(countWord)} near UW Seattle</div>
        <div style="font-size:13px;color:#e9d5ff;margin-top:4px;">Anchor: ${escapeHtml(anchor.label)} (within ${params.criteria.max_distance_miles} mi)</div>
      </td>
    </tr>
    <tr>
      <td style="background:#f8fafc;padding:20px 16px;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 12px 12px;">
        ${heldBackBanner}
        ${exactSection}
        ${likelySection}
        <div style="margin-top:24px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;line-height:1.6;">
          <div>Direct-source UW Seattle housing alerts · Zero duplicate listings.</div>
          <div style="margin-top:6px;">
            <a href="${escapeHtml(safeManage)}" style="color:#4b2e83;">Update Criteria</a> ·
            <a href="${escapeHtml(safePause)}" style="color:#4b2e83;">Pause Alerts</a> ·
            <a href="${escapeHtml(safeUnsub)}" style="color:#64748b;">Unsubscribe</a>
          </div>
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines: string[] = [
    `${params.appName} — ${params.modeLabel} (${modeBadge})`,
    `${countWord} within ${params.criteria.max_distance_miles} mi of ${anchor.label}`,
    '',
  ];

  if (params.heldBackCount > 0) {
    textLines.push(
      `[Staged Testing Mode] Showing ${params.matches.length} real matches now; ${params.heldBackCount} held back for simulation.`,
      '',
    );
  }

  for (const m of params.matches) {
    textLines.push(
      `[${m.tier.toUpperCase()}] ${m.listing.title}`,
      `  Rent: ${formatRent(m)} | ${formatHousingBadge(m.listing.housing_type)}`,
      `  Address: ${m.listing.normalized_address} (${m.distanceMiles.toFixed(2)} mi / ~${m.walkMinsEst} min walk)`,
      `  Link: ${sanitizeHttpUrl(m.listing.primary_url) ?? ''}`,
      '',
    );
  }

  textLines.push(
    '---',
    `Update criteria: ${safeManage}`,
    `Pause alerts: ${safePause}`,
    `Unsubscribe: ${safeUnsub}`,
  );

  // RFC 8058 One-Click Unsubscribe headers
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${safeUnsub}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };

  return {
    subject,
    html,
    text: textLines.join('\n'),
    headers,
  };
}
