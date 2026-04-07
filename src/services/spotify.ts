import type { Logger } from 'pino';
import z from 'zod';
import http from 'http';
import open from 'open';
import crypto from 'crypto';
import { handleResponse, withRetry } from '../utils/api';
export type SpotifyServiceDeps = {
  logger: Logger;
  SPOTIFY_CLIENT_ID: string;
  SPOTIFY_CLIENT_SECRET: string;
  SPOTIFY_REDIRECT_URI: string;
};

// ---- Schemas ----

const TokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
  refresh_token: z.string().optional(),
  scope: z.string(),
});

const UserSchema = z.object({
  id: z.string(),
});

const SearchResponseSchema = z.object({
  tracks: z.object({
    items: z.array(
      z.object({
        uri: z.string(),
        name: z.string(),
        artists: z.array(z.object({ name: z.string() })),
      }),
    ),
  }),
});

const CreatePlaylistResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  external_urls: z.object({ spotify: z.string() }),
});

// ---- Types ----

export type SpotifyService = {
  authenticate: () => Promise<string>; // returns access token
  getCurrentUserId: (accessToken: string) => Promise<string>;
  searchTrack: (title: string, accessToken: string) => Promise<string | null>; // returns spotify URI or null
  createPlaylist: (
    userId: string,
    name: string,
    accessToken: string,
  ) => Promise<string>; // returns playlist ID
  addTracksToPlaylist: (
    playlistId: string,
    trackUris: string[],
    accessToken: string,
  ) => Promise<void>;
};

function cleanTitle(title: string): string {
  return title
    .replace(/\(.*?\)/g, '') // remove (Official Music Video) etc
    .replace(/\[.*?\]/g, '') // remove [4K UPGRADE] etc
    .replace(/[–—]/g, '-') // normalise em-dashes to hyphens
    .replace(/ft\.|feat\./gi, '') // remove feat.
    .replace(/\s{2,}/g, ' ') // collapse extra spaces
    .trim();
}
// ---- Auth ----

function authenticate(
  deps: SpotifyServiceDeps,
): SpotifyService['authenticate'] {
  return async function () {
    const {
      logger,
      SPOTIFY_CLIENT_ID,
      SPOTIFY_CLIENT_SECRET,
      SPOTIFY_REDIRECT_URI,
    } = deps;

    const state = crypto.randomBytes(8).toString('hex');
    const scope = 'playlist-modify-public playlist-modify-private';

    const authUrl = new URL('https://accounts.spotify.com/authorize');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', SPOTIFY_CLIENT_ID);
    authUrl.searchParams.set('scope', scope);
    authUrl.searchParams.set('redirect_uri', SPOTIFY_REDIRECT_URI);
    authUrl.searchParams.set('state', state);

    // Wait for the OAuth callback on a local server
    const code = await new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url!, `http://127.0.0.1`);
        const returnedState = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>Auth complete! You can close this tab.</h1>');
        server.close();

        if (error || returnedState !== state) {
          return reject(new Error(error ?? 'State mismatch'));
        }
        resolve(code!);
      });

      server.listen(8888, '127.0.0.1', () => {
        logger.info('Opening Spotify login in browser...');
        open(authUrl.toString());
      });
    });

    // Exchange code for token
    const tokenResponse = await fetch(
      'https://accounts.spotify.com/api/token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString('base64')}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: SPOTIFY_REDIRECT_URI,
        }),
      },
    );

    const token = await handleResponse(
      tokenResponse,
      TokenResponseSchema,
      logger,
      'Failed to get access token',
    );
    logger.info({ scope: token.scope }, 'Token scopes granted'); // add here
    logger.info('Spotify authentication successful');
    return token.access_token;
  };
}

// ---- Methods ----

function getCurrentUserId(
  deps: SpotifyServiceDeps,
): SpotifyService['getCurrentUserId'] {
  return (accessToken) =>
    withRetry(async () => {
      const { logger } = deps;
      const response = await fetch('https://api.spotify.com/v1/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const user = await handleResponse(
        response,
        UserSchema,
        logger,
        'Failed to get current user',
      );
      return user.id;
    }, deps.logger);
}

function searchTrack(deps: SpotifyServiceDeps): SpotifyService['searchTrack'] {
  return (title, accessToken) =>
    withRetry(async () => {
      const { logger } = deps;

      const url = new URL('https://api.spotify.com/v1/search');
      url.searchParams.set('q', cleanTitle(title));
      url.searchParams.set('type', 'track');
      url.searchParams.set('limit', '1');

      const response = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      const data = await handleResponse(
        response,
        SearchResponseSchema,
        logger,
        'Failed to search for track',
      );
      const first = data.tracks.items[0];

      if (!first) {
        logger.warn({ title }, 'No track found');
        return null;
      }

      return first.uri;
    }, deps.logger);
}

function createPlaylist(
  deps: SpotifyServiceDeps,
): SpotifyService['createPlaylist'] {
  return (_userId, name, accessToken) =>
    withRetry(async () => {
      const { logger } = deps;
      const response = await fetch(`https://api.spotify.com/v1/me/playlists`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, public: false }),
      });

      const playlist = await handleResponse(
        response,
        CreatePlaylistResponseSchema,
        logger,
        'Failed to create playlist',
      );
      logger.info(
        { playlistUrl: playlist.external_urls.spotify },
        'Playlist created',
      );
      return playlist.id;
    }, deps.logger);
}

function addTracksToPlaylist(
  deps: SpotifyServiceDeps,
): SpotifyService['addTracksToPlaylist'] {
  return async function (playlistId, trackUris, accessToken) {
    const { logger } = deps;

    // Spotify max is 100 tracks per request — batch them
    const chunks: string[][] = [];
    for (let i = 0; i < trackUris.length; i += 100) {
      chunks.push(trackUris.slice(i, i + 100));
    }

    for (const chunk of chunks) {
      const url = `https://api.spotify.com/v1/playlists/${playlistId}/tracks`;
      logger.info({ playlistId, chunkSize: chunk.length }, 'Adding tracks chunk');
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ uris: chunk }),
      });

      await handleResponse(
        response,
        z.object({ snapshot_id: z.string() }),
        logger,
        'Failed to add tracks',
      );
    }

    logger.info({ total: trackUris.length }, 'Tracks added to playlist');
  };
}

// ---- Factory ----

export function createSpotifyService(deps: SpotifyServiceDeps): SpotifyService {
  const retry = <T>(fn: () => Promise<T>) => withRetry(fn, deps.logger);

  const svc = {
    authenticate: authenticate(deps),
    getCurrentUserId: getCurrentUserId(deps),
    searchTrack: searchTrack(deps),
    createPlaylist: createPlaylist(deps),
    addTracksToPlaylist: addTracksToPlaylist(deps),
  };

  return {
    ...svc,
    getCurrentUserId: (t) => retry(() => svc.getCurrentUserId(t)),
    searchTrack: (title, t) => retry(() => svc.searchTrack(title, t)),
    createPlaylist: (u, n, t) => retry(() => svc.createPlaylist(u, n, t)),
    addTracksToPlaylist: (id, uris, t) =>
      retry(() => svc.addTracksToPlaylist(id, uris, t)),
  };
}
