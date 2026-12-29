// Monorepo aware by default (Expo SDK 52+): watches the workspace and resolves
// @workspace/* packages through pnpm's symlinks.
const { getDefaultConfig } = require("expo/metro-config");

module.exports = getDefaultConfig(__dirname);
