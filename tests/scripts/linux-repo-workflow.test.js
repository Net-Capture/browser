const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

describe('APT and DNF repository publishing', () => {
  const workflowPath = path.resolve(__dirname, '../../.github/workflows/release.yml');
  const uploadScriptPath = path.resolve(__dirname, '../../scripts/publish/upload-repo-package.sh');

  function loadWorkflow() {
    return YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  }

  function jobCommands(name) {
    return loadWorkflow().jobs[name].steps.filter((step) => step.run).map((step) => step.run);
  }

  test('deb job checks the APT token and uploads after the draft release', () => {
    const commands = jobCommands('build-linux-deb');
    const check = commands.find((cmd) => cmd.includes('APT_UPLOAD_TOKEN'));
    const publish = commands.indexOf('bash scripts/publish/ci-publish.sh linux deb');
    const upload = commands.indexOf('bash scripts/publish/upload-repo-package.sh apt');

    expect(check).toBeDefined();
    expect(check).toContain('::error::APT_UPLOAD_TOKEN is missing');
    expect(upload).toBeGreaterThan(publish);
  });

  test('rpm job checks the DNF token and uploads after installing rpm support', () => {
    const commands = jobCommands('build-linux-rpm');
    const check = commands.find((cmd) => cmd.includes('DNF_UPLOAD_TOKEN'));
    const install = commands.findIndex((cmd) => cmd.includes('apt-get install') && cmd.includes('rpm'));
    const publish = commands.indexOf('bash scripts/publish/ci-publish.sh linux rpm');
    const upload = commands.indexOf('bash scripts/publish/upload-repo-package.sh dnf');

    expect(check).toBeDefined();
    expect(check).toContain('::error::DNF_UPLOAD_TOKEN is missing');
    expect(install).toBeGreaterThanOrEqual(0);
    expect(upload).toBeGreaterThan(publish);
  });

  test('the upload script publishes chunked packages to the right domain and channel', () => {
    const script = fs.readFileSync(uploadScriptPath, 'utf8');

    expect(script).toContain('load_release');
    expect(script).toContain('https://apt.napture.xyz');
    expect(script).toContain('https://dnf.napture.xyz');
    expect(script).toContain('APT_UPLOAD_TOKEN');
    expect(script).toContain('DNF_UPLOAD_TOKEN');
    expect(script).toContain('split -b 25M');
    expect(script).toContain('dpkg-deb -f');
    expect(script).toContain('rpm -qp --qf');
    expect(script).toContain('/_publish?channel=$CHANNEL&arch=$arch');
    expect(script).toContain('X-Package-Name: $package');
    expect(script).toContain('X-Upload-Id: $upload_id');
    expect(script).toContain('X-Chunk-Index: $index');
    expect(script).toContain('X-Chunk-Total: $total');
  });
});
