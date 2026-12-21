// The build number comes from the cloud build, so every new version is higher than the last.
module.exports = ({ config }) => {
  const build = Number(process.env.BUILD_NUMBER || 1);
  return {
    ...config,
    version: `1.0.${build}`,
    android: { ...config.android, versionCode: build },
    extra: { ...(config.extra || {}), build },
  };
};
