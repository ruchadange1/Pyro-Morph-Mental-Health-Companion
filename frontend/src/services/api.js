const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const IS_SUPABASE_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

const DEFAULT_AVATAR = {
  gender: null,
  name: 'Pyro',
  personality: 'warm',
};

function makeError(status, message) {
  const err = new Error(message);
  err.response = {
    status,
    data: { message },
  };
  return err;
}

function cacheKey(userId) {
  return `pyro_profile_cache_${userId}`;
}

function loadUserCache(userId) {
  try {
    const parsed = JSON.parse(localStorage.getItem(cacheKey(userId)) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveUserCache(userId, patch) {
  const current = loadUserCache(userId);
  const next = { ...current, ...patch, lastActive: new Date().toISOString() };
  localStorage.setItem(cacheKey(userId), JSON.stringify(next));
  return next;
}

function mapUser(authUser, profile) {
  const cache = loadUserCache(authUser.id);
  const baseName = profile?.full_name || authUser.user_metadata?.full_name || authUser.email?.split('@')[0] || 'User';

  return {
    _id: authUser.id,
    id: authUser.id,
    name: baseName,
    email: authUser.email,
    avatar: { ...DEFAULT_AVATAR, ...(cache.avatar || {}) },
    onboarded: Boolean(cache.onboarded),
    messageCount: Number(cache.messageCount) || 0,
    moodHistory: Array.isArray(cache.moodHistory) ? cache.moodHistory : [],
    createdAt: authUser.created_at || authUser.createdAt || new Date().toISOString(),
    lastActive: cache.lastActive || authUser.last_sign_in_at || authUser.created_at || authUser.createdAt || new Date().toISOString(),
  };
}

async function createSupabaseClient() {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

async function getAuthUserOrThrow() {
  const supabase = await createSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) {
    throw makeError(401, 'Not authorized. Please log in again.');
  }
  return data.user;
}

async function getOrCreateProfile(authUser, fallbackName = '') {
  const supabase = await createSupabaseClient();
  const { data: existing, error: selectError } = await supabase
    .from('profiles')
    .select('id, full_name, username, avatar_url, created_at, updated_at')
    .eq('id', authUser.id)
    .maybeSingle();

  if (selectError) {
    throw makeError(500, selectError.message || 'Could not fetch profile');
  }

  if (existing) return existing;

  const insertPayload = {
    id: authUser.id,
    full_name: fallbackName || authUser.user_metadata?.full_name || authUser.email?.split('@')[0] || 'User',
  };

  const { data: created, error: insertError } = await supabase
    .from('profiles')
    .insert(insertPayload)
    .select('id, full_name, username, avatar_url, created_at, updated_at')
    .single();

  if (insertError) {
    throw makeError(500, insertError.message || 'Could not create profile');
  }

  return created;
}

function getMockState() {
  const raw = localStorage.getItem('pyro_mock_auth_state');
  try {
    return raw ? JSON.parse(raw) : { currentUserId: null, users: {} };
  } catch {
    return { currentUserId: null, users: {} };
  }
}

function setMockState(state) {
  localStorage.setItem('pyro_mock_auth_state', JSON.stringify(state));
}

function getCurrentMockUser() {
  const state = getMockState();
  const user = state.currentUserId ? state.users[state.currentUserId] : null;
  return user || null;
}

function saveMockUser(user) {
  const state = getMockState();
  state.users[user.id] = user;
  setMockState(state);
}

function setMockCurrentUserId(userId) {
  const state = getMockState();
  state.currentUserId = userId;
  setMockState(state);
}

function findMockUserByEmail(email) {
  const state = getMockState();
  return Object.values(state.users).find((user) => user.email === email) || null;
}

function createMockUser({ name, email, password }) {
  const userId = `mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const user = {
    id: userId,
    name,
    email,
    password,
    avatar: DEFAULT_AVATAR,
    onboarded: false,
    messageCount: 0,
    moodHistory: [],
    createdAt: new Date().toISOString(),
    lastActive: new Date().toISOString(),
  };
  saveMockUser(user);
  return user;
}

async function getMockAuthUserOrThrow() {
  const user = getCurrentMockUser();
  if (!user) {
    throw makeError(401, 'Not authorized. Please log in again.');
  }
  return user;
}

async function getMockOrCreateProfile(user) {
  return {
    id: user.id,
    full_name: user.name,
    username: user.email.split('@')[0],
    avatar_url: null,
    created_at: user.createdAt,
    updated_at: new Date().toISOString(),
  };
}

export const authAPI = {
  async register(data) {
    const name = String(data?.name || '').trim();
    const email = String(data?.email || '').trim().toLowerCase();
    const password = String(data?.password || '');

    if (!name || !email || !password) throw makeError(400, 'Please provide name, email, and password');
    if (name.length < 2) throw makeError(400, 'Name must be at least 2 characters');
    if (password.length < 6) throw makeError(400, 'Password must be at least 6 characters');

    if (IS_SUPABASE_CONFIGURED) {
      const { createClient } = await import('@supabase/supabase-js');
      const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      const { data: signUpData, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { full_name: name },
        },
      });

      if (error) throw makeError(400, error.message);
      if (!signUpData?.user) throw makeError(500, 'Could not create account');
      if (!signUpData.session) {
        throw makeError(400, 'Signup successful. Please verify your email, then sign in.');
      }

      const profile = await getOrCreateProfile(signUpData.user, name);
      const user = mapUser(signUpData.user, profile);

      return {
        data: {
          token: signUpData.session.access_token,
          user,
        },
      };
    }

    const existing = findMockUserByEmail(email);
    if (existing) throw makeError(400, 'A user with this email already exists.');

    const user = createMockUser({ name, email, password });
    setMockCurrentUserId(user.id);

    return {
      data: {
        token: `mock-token-${user.id}`,
        user,
      },
    };
  },

  async login(data) {
    const email = String(data?.email || '').trim().toLowerCase();
    const password = String(data?.password || '');

    if (!email || !password) throw makeError(400, 'Please provide email and password');

    if (IS_SUPABASE_CONFIGURED) {
      const { createClient } = await import('@supabase/supabase-js');
      const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      const { data: signInData, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw makeError(401, error.message || 'Invalid email or password');
      if (!signInData?.user || !signInData?.session) throw makeError(401, 'Invalid email or password');

      const profile = await getOrCreateProfile(signInData.user);
      const user = mapUser(signInData.user, profile);

      return {
        data: {
          token: signInData.session.access_token,
          user,
        },
      };
    }

    const existing = findMockUserByEmail(email);
    if (!existing || existing.password !== password) {
      throw makeError(401, 'Invalid email or password');
    }

    setMockCurrentUserId(existing.id);
    return {
      data: {
        token: `mock-token-${existing.id}`,
        user: existing,
      },
    };
  },

  async logout() {
    if (IS_SUPABASE_CONFIGURED) {
      const { createClient } = await import('@supabase/supabase-js');
      const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      await supabase.auth.signOut();
      return;
    }

    setMockCurrentUserId(null);
  },
};

export const userAPI = {
  async getMe() {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const profile = await getOrCreateProfile(authUser);
      return { data: { user: mapUser(authUser, profile) } };
    }

    const mockUser = await getMockAuthUserOrThrow();
    return { data: { user: mapUser(mockUser, await getMockOrCreateProfile(mockUser)) } };
  },

  async updateProfile(data) {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const supabase = await createSupabaseClient();
      const fullName = String(data?.name || '').trim();

      if (fullName) {
        const { error } = await supabase
          .from('profiles')
          .update({ full_name: fullName })
          .eq('id', authUser.id);
        if (error) throw makeError(400, error.message || 'Could not update profile');
      }

      const profile = await getOrCreateProfile(authUser, fullName);
      return { data: { success: true, user: mapUser(authUser, profile) } };
    }

    const user = await getMockAuthUserOrThrow();
    const fullName = String(data?.name || '').trim();
    if (fullName) {
      const updated = { ...user, name: fullName, lastActive: new Date().toISOString() };
      saveMockUser(updated);
      setMockCurrentUserId(updated.id);
      return { data: { success: true, user: mapUser(updated, await getMockOrCreateProfile(updated)) } };
    }

    return { data: { success: true, user } };
  },

  async updateAvatar(data) {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const current = loadUserCache(authUser.id);
      const gender = data?.gender ?? current.avatar?.gender ?? null;

      const nextAvatar = {
        ...(current.avatar || {}),
        gender,
        name: data?.name || (gender === 'female' ? 'Luna' : 'Pyro'),
        personality: data?.personality || 'warm',
      };

      saveUserCache(authUser.id, { avatar: nextAvatar });
      return { data: { success: true, avatar: nextAvatar } };
    }

    const user = await getMockAuthUserOrThrow();
    const gender = data?.gender ?? user.avatar?.gender ?? null;
    const nextAvatar = {
      ...user.avatar,
      gender,
      name: data?.name || (gender === 'female' ? 'Luna' : 'Pyro'),
      personality: data?.personality || 'warm',
    };
    const updated = { ...user, avatar: nextAvatar, lastActive: new Date().toISOString() };
    saveMockUser(updated);
    return { data: { success: true, avatar: nextAvatar } };
  },

  async completeOnboarding() {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const cache = saveUserCache(authUser.id, { onboarded: true });
      return { data: { success: true, onboarded: Boolean(cache.onboarded) } };
    }

    const user = await getMockAuthUserOrThrow();
    const updated = { ...user, onboarded: true, lastActive: new Date().toISOString() };
    saveMockUser(updated);
    return { data: { success: true, onboarded: true } };
  },

  async logMood(data) {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const mood = String(data?.mood || '').trim();
      if (!mood) throw makeError(400, 'Mood is required');

      const current = loadUserCache(authUser.id);
      const list = Array.isArray(current.moodHistory) ? current.moodHistory : [];
      list.push({ mood, note: String(data?.note || ''), date: new Date().toISOString() });

      const next = saveUserCache(authUser.id, { moodHistory: list.slice(-100) });
      return { data: { success: true, moodHistory: (next.moodHistory || []).slice(-30) } };
    }

    const user = await getMockAuthUserOrThrow();
    const mood = String(data?.mood || '').trim();
    if (!mood) throw makeError(400, 'Mood is required');

    const list = Array.isArray(user.moodHistory) ? user.moodHistory : [];
    const nextMood = [...list, { mood, note: String(data?.note || ''), date: new Date().toISOString() }].slice(-100);
    const updated = { ...user, moodHistory: nextMood, lastActive: new Date().toISOString() };
    saveMockUser(updated);
    return { data: { success: true, moodHistory: nextMood.slice(-30) } };
  },

  async incrementMessages() {
    if (IS_SUPABASE_CONFIGURED) {
      const authUser = await getAuthUserOrThrow();
      const current = loadUserCache(authUser.id);
      const nextCount = (Number(current.messageCount) || 0) + 1;
      saveUserCache(authUser.id, { messageCount: nextCount });
      return { data: { success: true, messageCount: nextCount } };
    }

    const user = await getMockAuthUserOrThrow();
    const nextCount = (Number(user.messageCount) || 0) + 1;
    const updated = { ...user, messageCount: nextCount, lastActive: new Date().toISOString() };
    saveMockUser(updated);
    return { data: { success: true, messageCount: nextCount } };
  },
};

export default { authAPI, userAPI };

