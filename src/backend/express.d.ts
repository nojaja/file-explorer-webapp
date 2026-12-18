import 'express-session';

type UserProfile = { email?: string; username?: string; name?: string };

declare module 'express-session' {
  interface SessionData {
    email: string;
    passport: { user?: { profile?: Express.User } };
    users: Record<string, object>;
    user: Express.User | null;
    accessToken: string | null;
    idToken: string | null;
    isAuthenticated: boolean;
    oauth2: Record<string, unknown>;
    githubAuthConfig: object;
    gitlabLogin: { state: string; host: string; expiresAt: number };
    selectedRootPathId: string;
  }
}

declare global {
  namespace Express {
    interface User extends UserProfile {
      profile?: UserProfile;
      accessToken?: string;
      idToken?: string;
    }

    interface Request {
      authorizedRootPathId?: string;
    }
  }
}
