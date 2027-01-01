// Importing Paykit installs its native library and checks it against the
// generated bindings. Jest has no native runtime, so both steps do nothing
// here. Everything else is the real package: its enums, records and errors.
/* global jest */
const { dirname, join } = require('path');

// The package does not export these files, so find them on disk.
const bindings = join(dirname(require.resolve('@synonymdev/react-native-paykit/package.json')), 'lib/module');
const generated = join(bindings, 'generated/paykit.js');

jest.doMock(join(bindings, 'NativeReactNativePaykit.js'), () => ({
  __esModule: true,
  default: { installRustCrate: () => true },
}));
jest.doMock(generated, () => ({
  ...jest.requireActual(generated),
  __esModule: true,
  default: { initialize: () => {} },
}));

// The same for react-native-mmkv: under Jest it keeps its values in memory by
// itself, but importing it still loads this native module.
jest.doMock('react-native-nitro-modules', () => ({}));
