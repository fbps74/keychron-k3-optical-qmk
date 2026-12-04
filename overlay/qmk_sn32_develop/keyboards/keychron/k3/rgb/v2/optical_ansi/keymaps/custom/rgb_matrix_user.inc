// Copyright 2026 the keychron-k3 overlay authors
// SPDX-License-Identifier: GPL-2.0-or-later

// Static colour per key, taken from the active per-key profile (keymap.c).
RGB_MATRIX_EFFECT(PER_KEY)

#ifdef RGB_MATRIX_CUSTOM_EFFECT_IMPLS

bool perkey_render(effect_params_t *params);

static bool PER_KEY(effect_params_t *params) {
    return perkey_render(params);
}

#endif // RGB_MATRIX_CUSTOM_EFFECT_IMPLS
