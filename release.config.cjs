// Plantilla Konnectere: semantic-release de un repo. master = estable (latest), qa = next, develop = beta.
// Si package.json tiene "private": true, @semantic-release/npm no publica (apps web/bff).
module.exports = {
  branches: [
    'master',
    { name: 'qa', prerelease: 'next', channel: 'next' },
    { name: 'develop', prerelease: 'beta', channel: 'beta' },
  ],
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
        // `chore(mfe): <paquete> <versión>` (mfe-bump, ADR 0011) cambia lo que se despliega: libera un patch.
        releaseRules: [{ type: 'chore', scope: 'mfe', release: 'patch' }],
      },
    ],
    ['@semantic-release/release-notes-generator', { preset: 'conventionalcommits' }],
    ['@semantic-release/changelog', { changelogFile: 'CHANGELOG.md' }],
    '@semantic-release/npm',
    [
      '@semantic-release/git',
      {
        assets: ['CHANGELOG.md', 'package.json'],
        message: 'chore(release): ${nextRelease.version} [skip ci]',
      },
    ],
    '@semantic-release/github',
  ],
};
