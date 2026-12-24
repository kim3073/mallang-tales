const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
// bundled story pages and their files are loaded as plain assets
for (const ext of ['html', 'css', 'woff2', 'mp3', 'webp', 'jpg', 'png', 'pack']) {
  if (!config.resolver.assetExts.includes(ext)) config.resolver.assetExts.push(ext);
}
config.resolver.sourceExts = config.resolver.sourceExts.filter((e) => e !== 'css');
module.exports = config;
