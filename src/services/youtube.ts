import type { Logger } from 'pino';
import z from 'zod';
import { handleResponse, withRetry } from '../utils/api';
export type YoutubeServiceDeps = {
  logger: Logger;
  YOUTUBE_DATA_API_KEY: string;
};

// Schema that matches the raw API response shape
const PlaylistResponseSchema = z.object({
  nextPageToken: z.string().optional(),
  items: z.array(
    z.object({
      snippet: z.object({
        title: z.string(),
      }),
    }),
  ),
});

export type YoutubeService = {
  extractPlaylistId: (url: string) => string;
  getPlaylistItems: (playlistId: string) => Promise<string[]>;
};

function extractPlayListId(
  deps: YoutubeServiceDeps,
): YoutubeService['extractPlaylistId'] {
  return function (url) {
    const { logger } = deps;
    const regex = /[?&]list=([^&]+)/;
    const match = url.match(regex);
    if (match?.[1]) {
      return match[1];
    }
    logger.error({ url }, 'Failed to extract playlist ID from URL');
    throw new Error('Invalid YouTube playlist URL');
  };
}

function getPlaylistVideos(
  deps: YoutubeServiceDeps,
): YoutubeService['getPlaylistItems'] {
  return async function (playlistId) {
    const { logger, YOUTUBE_DATA_API_KEY } = deps;

    const allTitles: string[] = [];
    let nextPageToken: string | undefined = undefined;

    do {
      const url = new URL(
        'https://www.googleapis.com/youtube/v3/playlistItems',
      );
      url.searchParams.set('part', 'snippet');
      url.searchParams.set('maxResults', '50');
      url.searchParams.set('playlistId', playlistId);
      url.searchParams.set('key', YOUTUBE_DATA_API_KEY);
      if (nextPageToken) {
        url.searchParams.set('pageToken', nextPageToken);
      }

      const data = await withRetry(async () => {
        const response = await fetch(url.toString());
        return handleResponse(
          response,
          PlaylistResponseSchema,
          logger,
          'Failed to fetch playlist items',
        );
      }, logger);

      // Extract just the titles from the nested structure
      const titles = data.items.map((item) => item.snippet.title);
      allTitles.push(...titles);

      nextPageToken = data.nextPageToken;
    } while (nextPageToken);

    return allTitles;
  };
}

export function createYoutubeService(deps: YoutubeServiceDeps): YoutubeService {
  return {
    extractPlaylistId: extractPlayListId(deps),
    getPlaylistItems: getPlaylistVideos(deps),
  };
}
