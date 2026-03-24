This project is a simple implementation of a CLI application that
allows users to enter the URL to a (public) spotify playlist and then
creates a spotify playlist containing those songs on their account.

# Setup

In order to run the application you need an env file containing the following variables:

YOUTUBE_DATA_API_KEY=your_youtube_data_api_key
SPOTIFY_CLIENT_ID=your_spotify_client_id
SPOTIFY_CLIENT_SECRET=your_spotify_client_secret
SPOTIFY_REDIRECT_URI=your_spotify_redirect_uri

You can obtain these by creating a project in the [Google Cloud Console](https://console.cloud.google.com/) and enabling the YouTube Data API, and by creating an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard/).
