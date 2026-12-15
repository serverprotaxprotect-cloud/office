// Token login for Claude (the AI assistant that helps the office manage tasks).
//
// Claude sends "Authorization: Bearer <CLAUDE_API_TOKEN>". It acts as one existing, active
// admin of one office (CLAUDE_ORG_ID + CLAUDE_ADMIN_USERNAME), shown on tasks and history
// as "Claude AI". It can only reach the /api/claude routes, never the rest of the API.
// If any of the three env vars is missing, every Claude request is refused.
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

module.exports = async (req, res, next) => {
  const expected = process.env.CLAUDE_API_TOKEN;
  const orgId = process.env.CLAUDE_ORG_ID;
  const adminUsername = process.env.CLAUDE_ADMIN_USERNAME;
  if (!expected || !orgId || !adminUsername) {
    return res.status(503).json({ success: false, message: 'Claude API is not set up on this server' });
  }
  const header = String(req.headers['authorization'] || '');
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!tokenMatches(token, expected)) {
    return res.status(401).json({ success: false, message: 'Invalid Claude API token' });
  }

  try {
    const orgRes = await db.runWithTenant({ bypassTenant: true }, () => db.query(
      `SELECT id, org_code, office_name, status,
              to_char(valid_until::date, 'YYYY-MM-DD') AS valid_until,
              force_read_only
       FROM organizations WHERE id=$1`,
      [orgId]
    ));
    const org = orgRes.rows[0];
    if (!org || org.status !== 'Active') {
      return res.status(403).json({ success: false, message: 'Organisation account is not active.' });
    }

    const adminRes = await db.runWithTenant({ organizationId: org.id }, () => db.query(
      `SELECT id, username, role, status FROM admins WHERE username=$1 AND organization_id=$2`,
      [adminUsername, org.id]
    ));
    const admin = adminRes.rows[0];
    if (!admin || admin.status !== 'Active') {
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
    req.claudeUser = user;
    req.organization = org;
    return db.runWithTenant({ organizationId: org.id, readOnly }, () => next());
  } catch (err) {
    console.error('Claude auth error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};
