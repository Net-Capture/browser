const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

function readScript(name) {
  return fs.readFileSync(path.join(ROOT, 'linux', name), 'utf8');
}

describe('APT package AppArmor sandbox setup', () => {
  test('post-install installs the bundled AppArmor profile before the dependency check', () => {
    const script = readScript('after-install-deb.sh');
    expect(script).toContain('profile="$resources/apparmor-profile"');
    expect(script).toContain('apparmor_status --enabled');
    expect(script).toContain('apparmor_parser --skip-kernel-load --debug "$profile"');
    expect(script).toContain('/etc/apparmor.d/napture');
    expect(script).toContain('apparmor_parser --replace --write-cache --skip-read-cache /etc/apparmor.d/napture');
    expect(script).toContain('sandbox="/opt/Napture/chrome-sandbox"');
    expect(script).toContain('chmod 4755 "$sandbox"');
    expect(script.indexOf('/etc/apparmor.d/napture')).toBeLessThan(script.indexOf('missing=""'));
    expect(script).not.toContain('--no-sandbox');
  });

  test('post-remove unloads and removes the AppArmor profile', () => {
    const script = readScript('after-remove-deb.sh');
    expect(script).toContain('remove|purge)');
    expect(script).toContain('/etc/apparmor.d/napture');
    expect(script).toContain('apparmor_parser --remove /etc/apparmor.d/napture');
  });
});
