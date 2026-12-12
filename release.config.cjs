// Plantilla Konnectere: semantic-release de un repo. master = estable (latest), qa = rc, develop = dev.
// Si package.json tiene "private": true, @semantic-release/npm no publica (apps web/bff).
module.exports = {
  branches: [
    'master',
    { name: 'qa', prerelease: 'rc', channel: 'rc' },
    { name: 'develop', prerelease: 'dev', channel: 'dev' },
  ],
  plugins: [
    ['@semantic-release/commit-analyzer', { preset: 'conventionalcommits' }],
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
