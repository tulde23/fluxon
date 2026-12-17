/**
 * fluxon.yaml as a JSON Schema (2026-12-11), for the project file's editor: completion, hover and
 * a first check as you type (monaco-yaml). The loader (project.ts) stays the judge: the editor
 * also shows its problems, and only text it accepts is saved. Free of imports, since the window
 * loads it; `projectSchema.test.ts` holds every key and choice here to the loader's.
 */

/** A secret is a reference, never the value: keylo:<name>, env:<VARIABLE> or file:<absolute path>. */
const SecretPattern = '^(keylo:.+|env:[A-Za-z_][A-Za-z0-9_]*|file:(~/|/|[A-Za-z]:[\\\\/]).+)$';

const secret = (description: string) => ({
  type: 'string',
  pattern: SecretPattern,
  patternErrorMessage: 'A reference to where the secret is kept: keylo:<name>, env:<VARIABLE> or file:<absolute path>. Never the secret itself.',
  description,
  defaultSnippets: [{ label: 'keylo:', body: 'keylo:${1:project/key/part}' }, { label: 'env:', body: 'env:${1:VARIABLE}' }, { label: 'file:', body: 'file:${1:~/keys/file}' }],
});

const path = (description: string) => ({ type: 'string', description });

const hooks = {
  type: 'object',
  description: 'Commands run around the build, in the app\'s root folder, on whichever machine runs that step.',
  additionalProperties: false,
  properties: {
    beforeBuild: { type: 'string', description: 'Runs before the build: before Expo\'s prebuild, Flutter\'s configuration and Gradle or Xcode.' },
    afterBuild: { type: 'string', description: 'Runs once the build has made its file.' },
    beforeUpload: { type: 'string', description: 'Runs before the upload to a store.' },
    afterUpload: { type: 'string', description: 'Runs after the upload went through.' },
  },
};

const signing = {
  description: 'The upload key the build signs with: one keylo: item holding every part, or each part on its own.',
  oneOf: [
    secret('One Keylo item holding the keystore, alias and passwords.'),
    {
      type: 'object',
      additionalProperties: false,
      required: ['keystore', 'alias', 'storePassword'],
      properties: {
        keystore: secret('The keystore file (.jks or .keystore).'),
        alias: { type: 'string', description: 'The key\'s alias in the keystore: as written, or a reference.' },
        storePassword: secret('The keystore\'s password.'),
        keyPassword: secret('The key\'s password. Without it, the store password is used.'),
      },
    },
  ],
};

const appStore = {
  description: 'The App Store Connect API key TestFlight builds ask and upload with: one keylo: item, or its three parts.',
  oneOf: [
    secret('One Keylo item holding the key, its id and the issuer.'),
    {
      type: 'object',
      additionalProperties: false,
      required: ['key', 'keyId', 'issuer'],
      properties: {
        key: secret('The .p8 key file.'),
        keyId: secret('The key\'s id, ten characters.'),
        issuer: secret('The issuer id, a UUID, from App Store Connect\'s Keys page.'),
      },
    },
  ],
};

const app = {
  type: 'object',
  description: 'One app: its framework, where it lives, and its Android and iOS sides.',
  additionalProperties: false,
  required: ['framework', 'root'],
  properties: {
    framework: { enum: ['expo', 'react-native', 'flutter', 'android', 'ios'], description: 'What the app is built with.' },
    root: path('The app\'s folder, relative to fluxon.yaml. "." when it is the project\'s folder.'),
    android: {
      type: 'object',
      description: 'The Android build.',
      additionalProperties: false,
      properties: {
        root: path('The Gradle project\'s folder, relative to the app\'s root, when it isn\'t the framework\'s usual one.'),
        module: { type: 'string', description: 'The Gradle module that is the app, when it isn\'t "app".' },
        id: { type: 'string', description: 'The applicationId, like com.example.app.' },
        versionCodeBase: { type: 'integer', minimum: 0, description: 'Where this app\'s version codes start: a watch app sharing a Play listing with the phone app starts higher.' },
        signing,
        play: {
          type: 'object',
          description: 'Google Play: the service account key that sets the version code and uploads, and the track.',
          additionalProperties: false,
          required: ['key'],
          properties: {
            key: secret('The Play service account\'s JSON key.'),
            track: { type: 'string', description: 'The track a bundle goes to. Default: internal.', examples: ['internal', 'alpha', 'beta', 'production'] },
            console: { type: 'string', description: 'The app\'s page in Play Console, copied from the browser. The Stores tab links to its dashboard.' },
          },
        },
        hooks,
      },
    },
    ios: {
      type: 'object',
      description: 'The iOS build, on the Mac.',
      additionalProperties: false,
      properties: {
        root: path('The Xcode project\'s folder, relative to the app\'s root, when it isn\'t the framework\'s usual one.'),
        scheme: { type: 'string', description: 'The Xcode scheme that builds the app.' },
        id: { type: 'string', description: 'The bundle id, like com.example.app.' },
        team: { type: 'string', pattern: '^[A-Z0-9]{10}$', description: 'The Apple team id: ten capital letters and digits, under Membership in the Apple Developer account.' },
        appStore,
        hooks,
      },
    },
    tests: path('Maestro flows, relative to the app\'s root.'),
    screenshots: path('Where the flows\' screenshots are saved when asked, relative to the app\'s root.'),
    biometrics: { enum: ['match'], description: 'match: Face ID and Touch ID prompts succeed during tests on an iOS simulator.' },
  },
};

export const ProjectSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'fluxon.yaml',
  description: 'A project as Fluxon builds it: its apps, their store ids and where their keys are kept.',
  type: 'object',
  additionalProperties: false,
  required: ['fluxon', 'name', 'apps'],
  properties: {
    fluxon: { const: 1, description: 'The version of this file\'s format. Always 1.' },
    name: { type: 'string', description: 'The project\'s name, on its tab and in Fluxon\'s lists.' },
    icon: { type: 'string', pattern: '\\.(png|jpe?g|webp|svg|ico|gif)$', description: 'The picture on the project\'s tab, relative to fluxon.yaml. Without it, the app\'s own icon.' },
    apps: { type: 'object', description: 'The project\'s apps, by a short name of your choosing.', additionalProperties: app, minProperties: 1 },
    versions: {
      type: 'object',
      description: 'Where the version is kept, and how build numbers are chosen.',
      additionalProperties: false,
      properties: {
        marketing: { type: 'string', description: 'The file the app version is read from and written to: app.json#expo.version, a Gradle file, or a pubspec.yaml.' },
        numbers: { enum: ['store', 'file'], description: 'store: the next build number is one more than the store\'s highest. file: the one in the file.' },
      },
    },
    recipes: {
      type: 'object',
      description: 'The project\'s own commands, shown in the Builds tab: name: command, or name with run, platform and cwd.',
      additionalProperties: {
        oneOf: [
          { type: 'string', description: 'The command, run on this PC from the project\'s folder.' },
          {
            type: 'object',
            additionalProperties: false,
            required: ['run'],
            properties: {
              run: { type: 'string', description: 'The command.' },
              platform: { enum: ['android', 'ios'], description: 'ios runs it on the Mac. Default: android, on this PC.' },
              cwd: path('The folder it runs in, relative to fluxon.yaml.'),
            },
          },
        ],
      },
    },
    devices: {
      type: 'object',
      description: 'What the Devices tab offers beyond any app.',
      additionalProperties: false,
      properties: {
        links: { type: 'object', description: 'Links to open on a device, by name.', additionalProperties: { type: 'string' } },
        pushes: { type: 'object', description: 'Notification payload files a simulator can be sent, by name.', additionalProperties: { type: 'string' } },
        typing: { type: 'array', description: 'Text offered for typing into a device, such as test accounts.', items: { type: 'string' } },
        wear: {
          type: 'object',
          description: 'The Wear OS capabilities the phone and watch apps announce, for the pairing check.',
          additionalProperties: false,
          properties: {
            phone: { type: 'string', description: 'The phone app\'s capability.' },
            watch: { type: 'string', description: 'The watch app\'s capability.' },
          },
        },
      },
    },
  },
} as const;
