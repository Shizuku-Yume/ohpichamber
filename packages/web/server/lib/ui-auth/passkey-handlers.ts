import type { Request, Response } from '../shared/http-contracts.js';
import type { CreatedClient } from '../client-auth/contracts.js';
import type { UiAuthOptions } from './ui-auth.js';
import type { createUiPasskeys } from './ui-passkeys.js';
import type { createSignedSessions } from './signed-sessions.js';
import { hasErrorDetails, isTrustedDeviceRequest, readBody, type SessionCreated } from './auth-request.js';
import { admitLoginAttempt, clearRateLimit, recordFailedAttempt } from './login-rate-limit.js';
import { isString } from '../shared/guards.js';
import { problem } from '../shared/http-problem.js';

const isNumber = (value: unknown): value is number => typeof value === 'number';

interface PasskeyHandlerOptions {
  getPasskeys: () => ReturnType<typeof createUiPasskeys>;
  clientAuthController: UiAuthOptions['clientAuthController'];
  sessions: ReturnType<typeof createSignedSessions>;
  rotateJwtSecret: () => void;
}

export function createPasskeyHandlers({ getPasskeys, clientAuthController, sessions, rotateJwtSecret }: PasskeyHandlerOptions) {
  const { resolveSessionTtlMs, issueSession, clearSessionCookie } = sessions;

  const respondPasskeyError = (res: Response, cause: unknown) => {
    const error = hasErrorDetails(cause) ? cause : undefined;
    const statusCode = isNumber(error?.statusCode) ? error.statusCode : 400;
    problem(res, statusCode, statusCode >= 500 ? 'OPERATION_FAILED' : 'INVALID_REQUEST', String(error?.message || 'Passkey request failed'), statusCode >= 500 ? { title: 'Host operation failed' } : undefined);
  };

  const handlePasskeyStatus = (req: Request, res: Response) => {
    try {
      res.json(getPasskeys().getStatus(req));
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyRegistrationOptions = async (req: Request, res: Response) => {
    try {
      const body = readBody(req);
      const label = isString(body?.label) ? body.label : '';
      const options = await getPasskeys().beginRegistration(req, { label });
      res.json(options);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyRegistrationVerify = async (req: Request, res: Response) => {
    try {
      const result = await getPasskeys().finishRegistration(req.body);
      res.json(result);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyAuthenticationOptions = async (req: Request, res: Response) => {
    try {
      const options = await getPasskeys().beginAuthentication(req);
      res.json(options);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyAuthenticationVerify = async (req: Request, res: Response) => {
    if (!(await admitLoginAttempt(req, res))) {
      return;
    }

    try {
      await getPasskeys().finishAuthentication(req.body);
    } catch (error) {
      await recordFailedAttempt(req);
      respondPasskeyError(res, error);
      return;
    }
    await clearRateLimit(req);

    try {
      const body = readBody(req);
      const trustDevice = isTrustedDeviceRequest(body?.trustDevice);
      const ttlMs = resolveSessionTtlMs(trustDevice);
      await issueSession(req, res, { trustDevice });
      let clientTokenResult: CreatedClient | null = null;
      if (body?.issueClientToken === true && clientAuthController?.createClient) {
        clientTokenResult = await clientAuthController.createClient({
          fallbackLabel: body?.clientLabel,
          expiresAt: new Date(Date.now() + ttlMs).toISOString(),
          clientKind: body?.clientKind,
          dedupeKey: body?.dedupeKey,
          authMethod: 'passkey',
          deviceName: body?.deviceName,
          devicePlatform: body?.devicePlatform,
          deviceModel: body?.deviceModel,
          appVersion: body?.appVersion,
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      const result: SessionCreated = { authenticated: true };
      if (clientTokenResult?.token) {
        result.clientToken = clientTokenResult.token;
        result.client = clientTokenResult.client;
      }
      res.json(result);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyList = (req: Request, res: Response) => {
    try {
      res.json({ passkeys: getPasskeys().listPasskeys(req) });
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyRevoke = (req: Request, res: Response) => {
    try {
      const result = getPasskeys().revokePasskey(req, req.params?.id);
      res.json(result);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handlePasskeyRename = (req: Request, res: Response) => {
    try {
      const result = getPasskeys().renamePasskey(req, req.params?.id, readBody(req)?.label);
      res.json(result);
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  const handleResetAuth = (req: Request, res: Response) => {
    try {
      const passkeyResult = getPasskeys().clearAllPasskeys();
      rotateJwtSecret();
      clearSessionCookie(req, res);
      res.json({
        cleared: true,
        clearedPasskeys: passkeyResult.clearedCount,
        signedOutEverywhere: true,
      });
    } catch (error) {
      respondPasskeyError(res, error);
    }
  };

  return {
    handlePasskeyStatus,
    handlePasskeyRegistrationOptions,
    handlePasskeyRegistrationVerify,
    handlePasskeyAuthenticationOptions,
    handlePasskeyAuthenticationVerify,
    handlePasskeyList,
    handlePasskeyRevoke,
    handlePasskeyRename,
    handleResetAuth,
  };
}
