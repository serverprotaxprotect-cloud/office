// Token login for Claude (the AI assistant that helps the office manage tasks).
//
// Claude sends "Authorization: Bearer <CLAUDE_API_TOKEN>". It acts as one existing, active
// admin (CLAUDE_ADMIN_USERNAME, and CLAUDE_ORG_ID only if that username is in several offices),
// shown on tasks and history as "Claude AI". The same token also works on the rest of the
// office API (middleware/auth.js and adminAuth.js hand it here), except login, password and
// passkey routes, so Claude can do what that admin can do in the office pages.
// Without CLAUDE_API_TOKEN or CLAUDE_ADMIN_USERNAME every Claude request is refused.
const crypto = require('crypto');
const db = require('../db');
const { organizationReadOnly } = require('../services/authService');

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CLAUDE_NAME = 'Claude AI';

function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

// Paths Claude may never use, even with a valid token: its own login, password and passkeys.
const BLOCKED_PREFIXES = ['/api/auth', '/api/passkeys', '/api/super-admin'];

function bearer(req) {
  const header = String(req.headers['authorization'] || '');
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

// True when the request carries the Claude token (used by the other auth middlewares).
function isClaudeRequest(req) {
  const expected = process.env.CLAUDE_API_TOKEN;
  return !!expected && tokenMatches(bearer(req), expected);
}

async function claudeAuth(req, res, next) {
  const path = String(req.originalUrl || '').split('?')[0].toLowerCase();
  if (BLOCKED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) {
    return res.status(403).json({ success: false, message: 'Not allowed for the Claude token' });
  }
  const expected = process.env.CLAUDE_API_TOKEN;
  const orgIdSetting = String(process.env.CLAUDE_ORG_ID || '').trim();
  const adminUsername = String(process.env.CLAUDE_ADMIN_USERNAME || '').trim();
  if (!expected || !adminUsername) {
    return res.status(503).json({ success: false, message: 'Claude API is not set up on this server' });
  }
  if (!tokenMatches(bearer(req), expected)) {
    return res.status(401).json({ success: false, message: 'Invalid Claude API token' });
  }

  try {
    // Same username match as the login page (services/authService.js): case and spaces ignored.
    // The office is found from the admin; CLAUDE_ORG_ID is only needed if that username
    // exists in more than one office.
    const found = await db.runWithTenant({ bypassTenant: true }, () => db.query(
      `SELECT a.id, a.username, a.role, COALESCE(a.status, 'Active') AS status,
              o.id AS org_id, o.org_code, o.office_name, o.status AS org_status,
              to_char(o.valid_until::date, 'YYYY-MM-DD') AS valid_until, o.force_read_only
       FROM admins a JOIN organizations o ON o.id = a.organization_id
       WHERE lower(trim(a.username)) = lower($1)
         AND ($2 = '' OR o.id::text = $2)`,
      [adminUsername, orgIdSetting]
    ));
    if (!found.rows.length) {
      return res.status(403).json({ success: false, message: 'Claude admin account not found.' });
    }
    if (found.rows.length > 1) {
      return res.status(409).json({ success: false, message: 'Admin username is in more than one office: set CLAUDE_ORG_ID.' });
    }
    const row = found.rows[0];
    const admin = { id: row.id, username: row.username, role: row.role, status: row.status };
    const org = {
      id: row.org_id, org_code: row.org_code, office_name: row.office_name, status: row.org_status,
      valid_until: row.valid_until, force_read_only: row.force_read_only,
    };
    if (org.status !== 'Active') {
      return res.status(403).json({ success: false, message: 'Organisation account is not active.' });
    }
    if (admin.status !== 'Active') {
      return res.status(403).json({ success: false, message: 'Claude admin account is not active.' });
    }

    const readOnly = organizationReadOnly(org);
    if (readOnly && WRITE_METHODS.has(req.method)) {
      return res.status(403).json({ success: false, message: 'Organisation is read-only.', read_only: true });
    }

    // Same shape as an admin login token (services/authService.js userPayload), so the
    // normal task code treats Claude like that admin. emp_id stays the admin's username,
    // so replies and status changes on tasks Claude assigns notify that admin.
    const user = {
      id: admin.id,
      emp_id: admin.username,
      username: admin.username,
      name: CLAUDE_NAME,
      formal_name: CLAUDE_NAME,
      role: admin.role,
      user_type: 'admin',
      is_admin: true,
      is_claude: true,
      organization_id: org.id,
      organization_code: org.org_code,
      organization_name: org.office_name,
      read_only: readOnly,
    };
    req.user = user;
    req.admin = user;
    req.claudeUser = user;
    req.organization = org;
    return db.runWithTenant({ organizationId: org.id, readOnly }, () => next());
  } catch (err) {
    console.error('Claude auth error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

module.exports = claudeAuth;
module.exports.isClaudeRequest = isClaudeRequest;
