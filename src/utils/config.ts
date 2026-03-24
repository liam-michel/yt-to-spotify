import { z } from 'zod';

const configSchema = z.object({
  YOUTUBE_DATA_API_KEY: z.string(),
  SPOTIFY_CLIENT_ID: z.string(),
  SPOTIFY_CLIENT_SECRET: z.string(),
  SPOTIFY_REDIRECT_URI: z.string(),
});

export type AppConfig = z.infer<typeof configSchema>;

export function readConfig() {
  const env = configSchema.safeParse(process.env);
  if (!env.success) {
    throw new Error(
      env.error.issues.map((issue) => issue.message).join(', ') ||
        'Unknown configuration error',
    );
  }
  return env.data;
}
