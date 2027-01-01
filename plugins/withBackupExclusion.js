// Expo config plugin: keep the app's databases out of device backups.
//
// Two folders hold private data that describes this device's wallet:
//
//   MMKV         WDK's wallet list with cached addresses and balances, and
//                the app's own settings. Neither is a secret (the seed is in
//                the Keychain), but a backup copy would be readable.
//   expo-sqlite  Paykit's encrypted database. Its key never leaves the
//                device, and an old copy must not come back to life on
//                another phone.
//
// iOS backs up Documents by default. At every launch, before React Native
// starts, the app creates both folders if needed and sets
// NSURLIsExcludedFromBackupKey on them. Apple: excluding a directory excludes
// everything inside it, including files created later, so SQLite's -wal and
// -shm files are covered too.
//
// Android: app.json sets android.allowBackup to false. Since Android 12 that
// no longer stops a device-to-device transfer, so data extraction rules
// exclude every domain as well.
const { mkdirSync, writeFileSync } = require('fs');
const { join } = require('path');
const { AndroidConfig, withAndroidManifest, withAppDelegate, withDangerousMod } = require('expo/config-plugins');

const MARKER = '// paykit-wdk-wallet: backup exclusion';
const LAUNCH_ANCHOR = 'let delegate = ReactNativeDelegate()';

const HELPER = `
${MARKER}
/// Keeps the MMKV and SQLite folders out of iCloud and Finder backups (plugins/withBackupExclusion.js).
private func excludeDatabasesFromBackup() {
  guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
  for name in ["mmkv", "SQLite"] {
    var directory = documents.appendingPathComponent(name, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
    } catch {
      NSLog("Could not exclude %@ from backups: %@", name, error.localizedDescription)
    }
  }
}
`;

function withIosBackupExclusion(config) {
  return withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== 'swift') {
      throw new Error('withBackupExclusion: expected a Swift AppDelegate');
    }
    let contents = cfg.modResults.contents;
    if (contents.includes(MARKER)) return cfg;
    if (!contents.includes(LAUNCH_ANCHOR)) {
      throw new Error('withBackupExclusion: no ReactNativeDelegate() setup found in AppDelegate.swift');
    }
    contents = contents.replace(LAUNCH_ANCHOR, `excludeDatabasesFromBackup()\n    ${LAUNCH_ANCHOR}`);
    cfg.modResults.contents = `${contents.trimEnd()}\n${HELPER}`;
    return cfg;
  });
}

const RULES_NAME = 'no_backup_data_extraction_rules';

// The device_ domains are the same folders in device-protected storage.
const DOMAINS = [
  'root',
  'file',
  'database',
  'sharedpref',
  'external',
  'device_root',
  'device_file',
  'device_database',
  'device_sharedpref',
];

const EXCLUDE_ALL = DOMAINS.map((domain) => `    <exclude domain="${domain}" path="." />`).join('\n');

const RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${EXCLUDE_ALL}
  </cloud-backup>
  <device-transfer>
${EXCLUDE_ALL}
  </device-transfer>
</data-extraction-rules>
`;

function withAndroidRulesFile(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const directory = join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${RULES_NAME}.xml`), RULES_XML);
      return cfg;
    },
  ]);
}

function withAndroidRulesInManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    application.$['android:dataExtractionRules'] = `@xml/${RULES_NAME}`;
    return cfg;
  });
}

module.exports = function withBackupExclusion(config) {
  return withAndroidRulesInManifest(withAndroidRulesFile(withIosBackupExclusion(config)));
};
