const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

describe('APT, DNF and Pacman repository publishing', () => {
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

  test('pacman job checks its token, builds and uploads only to the pacman repository', () => {
    const commands = jobCommands('build-linux-pacman');
    const check = commands.find((cmd) => cmd.includes('PACMAN_UPLOAD_TOKEN'));
    const build = commands.findIndex((cmd) => cmd.includes('dist:linux:pacman'));
    const upload = commands.indexOf('bash scripts/publish/upload-repo-package.sh pacman');

    expect(check).toBeDefined();
    expect(check).toContain('::error::PACMAN_UPLOAD_TOKEN is missing');
    expect(commands.some((cmd) => cmd.includes('apt-get install') && cmd.includes('zstd'))).toBe(true);
    expect(build).toBeGreaterThanOrEqual(0);
    expect(upload).toBeGreaterThan(build);
    expect(commands.some((cmd) => cmd.includes('ci-publish.sh'))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('sign-assets.sh'))).toBe(false);
  });

  test('the upload script publishes chunked packages to the right domain and channel', () => {
    const script = fs.readFileSync(uploadScriptPath, 'utf8');

    expect(script).toContain('load_release');
    expect(script).toContain('https://apt.napture.xyz');
    expect(script).toContain('https://dnf.napture.xyz');
    expect(script).toContain('https://pacman.napture.xyz');
    expect(script).toContain('APT_UPLOAD_TOKEN');
    expect(script).toContain('DNF_UPLOAD_TOKEN');
    expect(script).toContain('PACMAN_UPLOAD_TOKEN');
    expect(script).toContain('split -b 25M');
    expect(script).toContain('dpkg-deb -f');
    expect(script).toContain('rpm -qp --qf');
    expect(script).toContain('tar --zstd -xOf');
    expect(script).toContain('pkg.tar.zst');
    expect(script).toContain('/_publish?channel=$CHANNEL&arch=$arch');
    expect(script).toContain('X-Package-Name: $package');
    expect(script).toContain('X-Upload-Id: $upload_id');
    expect(script).toContain('X-Chunk-Index: $index');
    expect(script).toContain('X-Chunk-Total: $total');
  });

  test('repository uploads use HTTP/1.1 and retry transient tunnel failures', () => {
    const script = fs.readFileSync(uploadScriptPath, 'utf8');
    expect(script).toContain('--http1.1');
    expect(script).toContain('--retry 5');
    expect(script).toContain('--retry-all-errors');
    expect(script).toContain('--retry-delay 2');

    const flatpak = jobCommands('build-flatpak').find((cmd) => cmd.includes('flatpak.napture.xyz/_publish'));
    expect(flatpak).toBeDefined();
    expect(flatpak).toContain('--http1.1');
    expect(flatpak).toContain('--retry 5');
    expect(flatpak).toContain('--retry-all-errors');
    expect(flatpak).toContain('--retry-delay 2');
  });

  test('the build workflow also builds pacman packages but never publishes a release', () => {
    const buildWorkflow = YAML.parse(
      fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/build.yml'), 'utf8')
    );
    const job = buildWorkflow.jobs['build-linux-pacman'];
    expect(job).toBeDefined();
    expect(job.needs).toBe('test');
    const commands = job.steps.filter((step) => step.run).map((step) => step.run);
    expect(commands.some((cmd) => cmd.includes('dist:linux:pacman'))).toBe(true);
    expect(commands.some((cmd) => cmd.includes('ci-publish.sh') || cmd.includes('gh release'))).toBe(false);
    const upload = job.steps.find((step) => String(step.uses || '').includes('upload-artifact'));
    expect(upload).toBeDefined();
    expect(upload.with.name).toBe('linux-pacman');
    expect(upload.with.path).toContain('dist/*.pkg.tar.zst');
  });

  test('APT and DNF packages remain release assets; pacman stays out of the release asset lists', () => {
    const lib = fs.readFileSync(path.resolve(__dirname, '../../scripts/publish/lib.sh'), 'utf8');
    const publish = fs.readFileSync(path.resolve(__dirname, '../../scripts/publish/ci-publish.sh'), 'utf8');
    expect(lib).not.toContain('pkg.tar.zst');
    expect(publish).not.toContain('pkg.tar.zst');
  });
});
