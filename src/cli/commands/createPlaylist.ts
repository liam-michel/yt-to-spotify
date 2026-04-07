import { createArgument, createCommand } from 'commander';
import { z } from 'zod';
import type { App } from '../../app';
import { instruction } from '../../app';

const createPlaylistArgs = z.object({
  playlistURL: z.string(),
});

const createPlaylist = (app: App) =>
  createCommand('create-playlist')
    .description('Create a Spotify playlist from a YouTube playlist URL')
    .addArgument(createArgument('<playlistURL>', 'The YouTube playlist URL'))
    .action(async (playlistURL: string) => {
      const { playlistURL: url } = createPlaylistArgs.parse({ playlistURL });

      await app
        .execute((deps) =>
          instruction(async () => {
            const { youtubeService, spotifyService, logger } = deps;

            // 1. Extract playlist ID from URL
            const playlistId = youtubeService.extractPlaylistId(url);

            // 2. Fetch all video titles from YouTube
            logger.info({ playlistId }, 'Fetching YouTube playlist items...');
            const titles = await youtubeService.getPlaylistItems(playlistId);
            logger.info({ count: titles.length }, 'Fetched titles');

            // 3. Authenticate with Spotify
            logger.info('Authenticating with Spotify...');
            const accessToken = await spotifyService.authenticate();

            // 4. Get Spotify user ID
            const userId = await spotifyService.getCurrentUserId(accessToken);
            logger.info({ userId }, 'Authenticated as Spotify user');

            // 5. Search for each title on Spotify, collect URIs
            logger.info('Searching for tracks on Spotify...');
            const trackUris: string[] = [];

            for (const title of titles) {
              const uri = await spotifyService.searchTrack(title, accessToken);
              if (uri) trackUris.push(uri);
            }
            logger.info(
              { found: trackUris.length, total: titles.length },
              'Tracks matched',
            );

            // 6. Create the Spotify playlist
            const playlistName = `YT Import ${new Date().toLocaleDateString()}`;
            const spotifyPlaylistId = await spotifyService.createPlaylist(
              userId,
              playlistName,
              accessToken,
            );

            // 7. Add tracks to playlist
            // Small delay to avoid a race condition where Spotify returns 403
            // immediately after playlist creation before ownership is established
            await new Promise((r) => setTimeout(r, 500));
            await spotifyService.addTracksToPlaylist(
              spotifyPlaylistId,
              trackUris,
              accessToken,
            );

            return {
              playlistName,
              found: trackUris.length,
              total: titles.length,
            };
          })
            .onSuccess(async ({ playlistName, found, total }) => {
              app.logger.info(
                `✅ Created "${playlistName}" with ${found}/${total} tracks`,
              );
            })
            .onError(async (error) => {
              app.logger.error({ error }, '❌ Failed to create playlist');
            }),
        )
        .once();
    });

export default createPlaylist;
