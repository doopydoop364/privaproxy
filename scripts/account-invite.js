#!/usr/bin/env node
"use strict";
// Run while the server is stopped: its account index is held in memory.
const { createAccounts } = require("../server/accounts");
const { appPath } = require("../server/paths");
const admin = process.argv.includes("--setup");
try {
  const accounts = createAccounts();
  const invitation = accounts.invite({ admin });
  console.log(appPath(`/register?invite=${invitation.token}`));
  console.log(`Expires: ${new Date(invitation.expiry).toISOString()}`);
} catch (e) { console.error(e.message); process.exitCode = 1; }
