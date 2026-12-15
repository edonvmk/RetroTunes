import { initDatabase } from '../db';
import { saveSettings } from '../settings';
import { createUser, ensureRbacSeeded, getUserCount } from '../auth/rbac';
import { out } from './shared';

export async function cmdAuthSetup(flags: Record<string, string | boolean>, asJson: boolean) {
  initDatabase();
  ensureRbacSeeded();
  if (getUserCount() > 0) {
    throw new Error('Server master account has already been set up.');
  }
  const username = typeof flags.username === 'string' ? flags.username.trim() : '';
  const password = typeof flags.password === 'string' ? flags.password : '';
  if (!username || password.length < 4) {
    throw new Error('Usage: cli auth setup --username <user> --password <pass (min 4 chars)> [--display-name <name>] [--email <email>] [--guest-roadie]');
  }
  const displayName = typeof flags['display-name'] === 'string' ? flags['display-name'].trim() : username;
  const email = typeof flags.email === 'string' ? flags.email.trim() : '';
  const allowGuestRoadie = Boolean(flags['guest-roadie']);

  const user = await createUser({
    username,
    displayName: displayName || username,
    email,
    password,
    roleNames: ['Label'],
  });
  saveSettings({
    authGateEnabled: true,
    authMode: 'local-accounts',
    allowGuestRoadie,
    hasCompletedOnboarding: true,
  });

  const payload = {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      roles: user.roles.map((r) => r.name),
    },
    authGateEnabled: true,
    authMode: 'local-accounts',
    allowGuestRoadie,
  };
  out(payload, asJson);
  return 0;
}
