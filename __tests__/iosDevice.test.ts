import { describe, expect, it } from 'vitest';

import { appProcessId, parseDeviceApp, parseDevicectlDevices } from '../src/engine/parse.ts';

/**
 * The shape `xcrun devicectl list devices --json-output -` printed on Xcode 27.3 (2026-12-22),
 * cut down to the fields read, with made-up names: a connected iPhone, an iPad on the network
 * with Developer Mode off, an iPhone that isn't reachable, a simulator (simctl lists those)
 * and a physical watch (reached through its phone).
 */
const physical = (
  identifier: string,
  family: string,
  connection: Record<string, unknown>,
  deviceProperties: Record<string, unknown>,
  marketingName = family,
) => ({
  identifier,
  properties: {
    connection,
    hardware: { fidelity: 'physical', reality: 'physical', productFamily: family, deviceType: family, marketingName },
    software: { osVersionNumber: '27.2.1' },
  },
  deviceProperties,
  connectionProperties: { pairingState: connection.pairingState, tunnelState: connection.state, transportType: connection.transportType },
});

const listed = JSON.stringify({
  info: { commandType: 'devicectl.list.devices', jsonVersion: 6, outcome: 'success' },
  result: {
    devices: [
      physical(
        'A1B2C3D4-1111-4111-8111-111111111111',
        'iPhone',
        { pairingState: 'paired', state: 'connected', transportType: 'localNetwork' },
        { name: 'Test iPhone', developerModeStatus: 'enabled', osVersionNumber: '27.2.1', bootState: 'booted' },
        'iPhone 16',
      ),
      physical(
        'A1B2C3D4-2222-4222-8222-222222222222',
        'iPad',
        { pairingState: 'paired', state: 'disconnected', transportType: 'localNetwork' },
        { name: 'Test iPad', developerModeStatus: 'disabled', osVersionNumber: '27.2.1' },
        'iPad Pro (12.9-inch) (6th generation)',
      ),
      physical('A1B2C3D4-3333-4333-8333-333333333333', 'iPhone', { pairingState: 'paired', state: 'unavailable' }, { name: 'Old iPhone', developerModeStatus: 'enabled' }),
      {
        identifier: 'C234654E-9E66-4B2E-AC0D-8A22CCC6DBA5',
        properties: { connection: { state: 'disconnected' }, hardware: { fidelity: 'simulated', productFamily: 'iPhone' } },
        deviceProperties: { name: 'iPhone 17 Pro' },
      },
      physical('5E0D7E2A-1B4C-4E59-9A11-3C2B9D8F7A60', 'appleWatch', { pairingState: 'paired', state: 'connected', transportType: 'wired' }, { name: 'Test Watch', developerModeStatus: 'enabled' }),
    ],
  },
});

describe('parseDevicectlDevices', () => {
  it('keeps physical iPhones and iPads, by CoreDevice identifier, and says which can be used', () => {
    expect(parseDevicectlDevices(listed)).toEqual([
      { identifier: 'A1B2C3D4-1111-4111-8111-111111111111', name: 'Test iPhone', model: 'iPhone 16', os: 'iOS 27.2.1', state: 'running' },
      { identifier: 'A1B2C3D4-2222-4222-8222-222222222222', name: 'Test iPad', model: 'iPad Pro (12.9-inch) (6th generation)', os: 'iOS 27.2.1', state: 'unauthorized' },
      { identifier: 'A1B2C3D4-3333-4333-8333-333333333333', name: 'Old iPhone', model: 'iPhone', os: 'iOS 27.2.1', state: 'offline' },
    ]);
  });

  it('counts a phone with no tunnel open right now as reachable: devicectl opens one when asked', () => {
    const idle = JSON.stringify({
      result: {
        devices: [
          physical(
            'A1B2C3D4-1111-4111-8111-111111111111',
            'iPhone',
            { pairingState: 'paired', state: 'disconnected', transportType: 'localNetwork' },
            { name: 'Test iPhone', developerModeStatus: 'enabled' },
          ),
        ],
      },
    });

    expect(parseDevicectlDevices(idle)[0]?.state).toBe('running');
  });

  it('reads the deprecated fields when the properties dictionary is missing', () => {
    const old = JSON.stringify({
      result: {
        devices: [
          {
            identifier: 'A1B2C3D4-1111-4111-8111-111111111111',
            properties: { hardware: { reality: 'physical', deviceType: 'iPhone' } },
            deviceProperties: { name: 'Test iPhone', developerModeStatus: 'enabled', osVersionNumber: '26.5' },
            connectionProperties: { pairingState: 'paired', tunnelState: 'connected', transportType: 'wired' },
          },
        ],
      },
    });

    expect(parseDevicectlDevices(old)).toEqual([
      { identifier: 'A1B2C3D4-1111-4111-8111-111111111111', name: 'Test iPhone', model: undefined, os: 'iOS 26.5', state: 'running' },
    ]);
  });

  it('drops an identifier that is not a UUID, since it reaches the Mac', () => {
    const bad = JSON.stringify({
      result: { devices: [physical("x'; rm -rf ~; '", 'iPhone', { pairingState: 'paired', state: 'connected', transportType: 'wired' }, { name: 'Bad' })] },
    });

    expect(parseDevicectlDevices(bad)).toEqual([]);
  });
});

describe('the app on a physical iPhone', () => {
  const bundle = 'file:///private/var/containers/Bundle/Application/B1B2B3B4-4444-4444-8444-444444444444/Orbit.app/';

  it('reads its version, build and whether a developer built it', () => {
    const apps = JSON.stringify({
      result: { apps: [{ bundleIdentifier: 'app.stayorbit', version: '1.0.5', bundleVersion: '96', builtByDeveloper: true, url: bundle }] },
    });

    expect(parseDeviceApp(apps, 'app.stayorbit')).toEqual({ version: '1.0.5', build: '96', url: bundle, developer: true });
    expect(parseDeviceApp(apps, 'app.other')).toBeUndefined();
    expect(parseDeviceApp(JSON.stringify({ result: { apps: [] } }), 'app.stayorbit')).toBeUndefined();
  });

  it("finds the app's own process, never an extension running from its bundle", () => {
    const processes = (list: { executable: string; processIdentifier: number }[]) => JSON.stringify({ result: { runningProcesses: list } });
    const extension = { executable: `${bundle}PlugIns/OrbitLocationPush.appex/OrbitLocationPush`, processIdentifier: 91229 };

    expect(appProcessId(processes([{ executable: 'file:///sbin/launchd', processIdentifier: 1 }, extension]), bundle)).toBeUndefined();
    expect(appProcessId(processes([extension, { executable: `${bundle}Orbit`, processIdentifier: 91300 }]), bundle)).toBe(91300);
    expect(appProcessId(processes([{ executable: `${bundle}Orbit`, processIdentifier: 91300 }]), bundle.slice(0, -1))).toBe(91300);
  });
});
