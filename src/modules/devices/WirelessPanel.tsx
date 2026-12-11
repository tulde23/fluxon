import { useCallback, useEffect, useRef, useState } from 'react';

import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { MdnsService, WirelessScan } from './api.ts';
import { t, useAction } from './tools/shared.tsx';

/** How often the network is asked again while the panel is open. */
const ScanMs = 3_000;

const isAddress = (value: string) => /^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(value.trim());

/**
 * Finding a Wear watch on the network, pairing with it once, and connecting.
 *
 * A watch is reached over Wi-Fi, and its port changes every time wireless debugging
 * is toggled or the watch reboots (six times in one afternoon, per orb's own prompt),
 * so discovery fills the address in when it can and the forms take it by hand when it
 * cannot. The watch shows two addresses: the pairing one under "Pair new device", used
 * once with a code, and the one on the main screen, used to connect. They are separate
 * forms here because mixing them up is the usual reason a watch "will not connect".
 */
/**
 * Connect a watch as a modal (2026-12-11): it opened inline above the screen and pushed the
 * device's view down. The window's own `<dialog>`, for the reason Confirm.tsx gives; Escape and
 * its close button both close it.
 */
export function WirelessDialog({ onConnected, onClose }: { onConnected: (deviceId: string | null) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const shown = dialog.current;

    shown?.showModal();

    return () => shown?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="wireless-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <WirelessPanel onConnected={onConnected} onClose={onClose} />
    </dialog>
  );
}

export function WirelessPanel({ onConnected, onClose }: { onConnected: (deviceId: string | null) => void; onClose: () => void }) {
  const [scan, setScan] = useState<WirelessScan | null>(null);
  const [connectAddress, setConnectAddress] = useState('');
  const [pairAddress, setPairAddress] = useState('');
  const [code, setCode] = useState('');
  const codeField = useRef<HTMLInputElement>(null);
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(async () => {
    setScan(await window.fluxon.devices.wirelessScan().catch(() => ({ available: false, services: [] })));
  }, []);

  useEffect(() => {
    void refresh();

    const timer = setInterval(() => void refresh(), ScanMs);

    return () => clearInterval(timer);
  }, [refresh]);

  const connectTo = (address: string) =>
    void run('connect', async () => {
      if (!isAddress(address)) {
        throw new Error(t('wireless.invalidAddress'));
      }

      try {
        const { deviceId } = await window.fluxon.devices.wirelessConnect(address.trim());

        onConnected(deviceId);

        return t('wireless.connected', { address });
      } catch (caught) {
        throw new Error(t('wireless.notPaired', { error: message(caught) }));
      }
    });

  const pairWith = () =>
    void run('pair', async () => {
      if (!isAddress(pairAddress)) {
        throw new Error(t('wireless.invalidAddress'));
      }

      if (!/^\d{6}$/.test(code.trim())) {
        throw new Error(t('wireless.invalidCode'));
      }

      await window.fluxon.devices.wirelessPair(pairAddress.trim(), code.trim());
      setCode('');

      // The same watch's connect service, if discovery has it, is the next step.
      const serial = scan?.services.find((service) => service.address === pairAddress.trim())?.serial;
      const next = scan?.services.find((service) => service.kind === 'connect' && service.serial === serial);

      if (next) {
        setConnectAddress(next.address);
      }

      return t('wireless.paired');
    });

  const use = (service: MdnsService) => {
    if (service.kind === 'connect') {
      setConnectAddress(service.address);
      connectTo(service.address);
    } else {
      setPairAddress(service.address);
      codeField.current?.focus();
    }
  };

  const restart = () =>
    void run('restart', async () => {
      await window.fluxon.devices.adbRestart();
      await refresh();
    });

  return (
    <section className="wireless">
      <div className="row">
        <h3 className="grow">{t('wireless.title')}</h3>
        <IconButton label={t('wireless.close')} path={Glyphs.close} onClick={onClose} />
      </div>

      <div className="wireless-grid">
        <div className="wireless-col">
          <h4>{t('wireless.found')}</h4>
          {scan === null && <p className="muted small">{t('wireless.searching')}</p>}
          {scan && !scan.available && (
            <div className="stack">
              <p className="warn-text small">{t('wireless.unavailable')}</p>
              <IconButton
                label={busy === 'restart' ? t('wireless.restarting') : t('wireless.restart')}
                path={Glyphs.refresh}
                spinning={busy === 'restart'}
                disabled={busy !== null}
                onClick={restart}
              />
              <p className="muted small">{t('wireless.restartHint')}</p>
            </div>
          )}
          {scan?.available && scan.services.length === 0 && <p className="muted small">{t('wireless.none')}</p>}
          {scan?.services.map((service) => (
            <div key={`${service.name}-${service.kind}`} className="service">
              <div className="grow">
                <div className="name">{service.serial ?? service.name}</div>
                <code className="address">{service.address}</code>
                <div className="small muted">{service.kind === 'connect' ? t('wireless.kindConnect') : t('wireless.kindPairing')}</div>
              </div>
              <IconButton
                tone="primary"
                label={service.kind === 'connect' ? t('wireless.useConnect') : t('wireless.usePair')}
                path={service.kind === 'connect' ? Glyphs.plug : Glyphs.pair}
                disabled={busy !== null}
                onClick={() => use(service)}
              />
            </div>
          ))}
        </div>

        <div className="wireless-col">
          <h4>{t('wireless.connectTitle')}</h4>
          <div className="row">
            <input
              className="field mono"
              placeholder={t('wireless.address')}
              value={connectAddress}
              onChange={(event) => setConnectAddress(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && connectTo(connectAddress)}
            />
            <IconButton
              tone="primary"
              label={busy === 'connect' ? t('wireless.connecting') : t('wireless.useConnect')}
              path={Glyphs.plug}
              disabled={busy !== null || !connectAddress.trim()}
              onClick={() => connectTo(connectAddress)}
            />
          </div>
          <p className="muted small">{t('wireless.connectHint')}</p>

          <h4>{t('wireless.pairTitle')}</h4>
          <div className="row">
            <input className="field mono" placeholder={t('wireless.address')} value={pairAddress} onChange={(event) => setPairAddress(event.target.value)} />
            <input
              ref={codeField}
              className="field mono code"
              placeholder={t('wireless.code')}
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              onKeyDown={(event) => event.key === 'Enter' && pairWith()}
            />
            <IconButton
              tone="primary"
              label={busy === 'pair' ? t('wireless.pairing') : t('wireless.usePair')}
              path={Glyphs.pair}
              disabled={busy !== null || !pairAddress.trim() || code.length !== 6}
              onClick={pairWith}
            />
          </div>
          <p className="muted small">{t('wireless.pairHint')}</p>

          {error && <p className="problem small">{common('error', { error })}</p>}
          {status && <p className="ok small">{status}</p>}
        </div>

        <details className="wireless-col steps">
          <summary>{t('wireless.steps')}</summary>
          <ol className="small">
            <li>{t('wireless.step1')}</li>
            <li>{t('wireless.step2')}</li>
            <li>{t('wireless.step3')}</li>
            <li>{t('wireless.step4')}</li>
            <li>{t('wireless.step5')}</li>
          </ol>
        </details>
      </div>
    </section>
  );
}
