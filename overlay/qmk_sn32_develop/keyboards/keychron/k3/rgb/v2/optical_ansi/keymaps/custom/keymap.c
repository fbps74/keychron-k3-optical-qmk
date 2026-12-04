// Copyright 2026 the keychron-k3 overlay authors
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Default layout plus VIA and per-key colour profiles.
//
// A profile is a palette of 16 RGB colours and one palette index per LED.
// The RGB matrix effect PER_KEY shows the working profile, scaled by the
// global brightness. The host edits the working profile over VIA's custom
// value channel 0 and saves it explicitly; nothing is written to EEPROM
// while colours are being tried out.
//
//   command  channel  value id  data
//   set/get  0        1 info    get: active profile, profile count, colours,
//                               LED count, PER_KEY mode number
//                               set: profile to load (drops unsaved changes)
//   set/get  0        2 palette index, r, g, b
//   set/get  0        3 keys    first LED, count (max 24), palette index each
//   set/get  0        4 enable  1 = show PER_KEY, 0 = back to the mode before
//   save     0        -         write the working profile to its slot
//
// Keycodes: QK_USER_0 toggles PER_KEY, QK_USER_1 selects the next profile.

#include "../default/keymap.c"
#include <lib/lib8tion/lib8tion.h>

#define PERKEY_COLORS 16
#define PERKEY_KEY_BYTES ((RGB_MATRIX_LED_COUNT + 1) / 2)
#define PERKEY_MAGIC 0xC3
#define PERKEY_MAX_CHUNK 24

enum perkey_value_id {
    PERKEY_INFO    = 1,
    PERKEY_PALETTE = 2,
    PERKEY_KEYS    = 3,
    PERKEY_ENABLE  = 4,
};

typedef struct __attribute__((packed)) {
    uint8_t magic;
    uint8_t active    : 4; // profile shown and edited
    uint8_t prev_mode : 4; // unused, kept zero
} perkey_header_t;

typedef struct __attribute__((packed)) {
    uint8_t palette[PERKEY_COLORS][3];
    uint8_t keys[PERKEY_KEY_BYTES]; // palette index per LED, 4 bits each
} perkey_profile_t;

_Static_assert(sizeof(perkey_header_t) == 2, "header size");
_Static_assert(sizeof(perkey_profile_t) == 90, "profile size");
_Static_assert(VIA_EEPROM_CUSTOM_CONFIG_SIZE == sizeof(perkey_header_t) + PERKEY_PROFILES * sizeof(perkey_profile_t), "custom config size");

static perkey_header_t  header;
static perkey_profile_t working;
static uint8_t          mode_before = RGB_MATRIX_DEFAULT_MODE;

static const uint8_t PROGMEM default_palette[PERKEY_COLORS][3] = {
    {0, 0, 0},       {255, 0, 0},   {255, 96, 0},   {255, 200, 0}, {0, 255, 0},   {0, 255, 160},
    {0, 200, 255},   {0, 0, 255},   {128, 0, 255},  {255, 0, 200}, {255, 255, 255}, {255, 160, 90},
    {96, 0, 0},      {0, 96, 0},    {0, 0, 96},     {64, 64, 64},
};

static uint8_t key_get(const perkey_profile_t *profile, uint8_t led) {
    uint8_t byte = profile->keys[led / 2];
    return (led & 1) ? (byte >> 4) : (byte & 0x0F);
}

static void key_set(perkey_profile_t *profile, uint8_t led, uint8_t color) {
    uint8_t *byte = &profile->keys[led / 2];
    *byte         = (led & 1) ? ((*byte & 0x0F) | (color << 4)) : ((*byte & 0xF0) | (color & 0x0F));
}

static uint32_t profile_offset(uint8_t profile) {
    return sizeof(perkey_header_t) + (uint32_t)profile * sizeof(perkey_profile_t);
}

static void profile_defaults(perkey_profile_t *profile, uint8_t index) {
    memcpy_P(profile->palette, default_palette, sizeof(default_palette));
    if (index == 0) {
        // Gaming: red under W A S D and the left/right arrows, the rest off.
        static const uint8_t PROGMEM red_keys[][2] = {{2, 2}, {3, 1}, {3, 2}, {3, 3}, {5, 13}, {5, 15}};
        memset(profile->keys, 0, sizeof(profile->keys));
        for (uint8_t i = 0; i < ARRAY_SIZE(red_keys); i++) {
            uint8_t led = g_led_config.matrix_co[pgm_read_byte(&red_keys[i][0])][pgm_read_byte(&red_keys[i][1])];
            if (led != NO_LED) {
                key_set(profile, led, 1);
            }
        }
    } else {
        memset(profile->keys, 0xAA, sizeof(profile->keys)); // all keys white
    }
}

static void profile_load(uint8_t profile) {
    via_read_custom_config(&working, profile_offset(profile), sizeof(working));
}

static void perkey_write_defaults(void) {
    for (uint8_t i = 0; i < PERKEY_PROFILES; i++) {
        profile_defaults(&working, i);
        via_update_custom_config(&working, profile_offset(i), sizeof(working));
    }
    header.magic     = PERKEY_MAGIC;
    header.active    = 0;
    header.prev_mode = 0;
    via_update_custom_config(&header, 0, sizeof(header));
    profile_load(header.active);
}

// Called by via_init(), before VIA decides whether its EEPROM area is valid.
void via_init_kb(void) {
    via_read_custom_config(&header, 0, sizeof(header));
    if (!via_eeprom_is_valid() || header.magic != PERKEY_MAGIC || header.active >= PERKEY_PROFILES) {
        perkey_write_defaults();
    } else {
        profile_load(header.active);
    }
}

// Called at the end of eeconfig_init(). On the first boot after flashing
// that runs after via_init() and formats the whole EEPROM, which would leave
// the profiles written above zeroed (all keys off) without this.
void eeconfig_init_user(void) {
    eeconfig_update_user(0);
    perkey_write_defaults();
}

bool perkey_render(effect_params_t *params) {
    RGB_MATRIX_USE_LIMITS(led_min, led_max);
    uint8_t val = rgb_matrix_config.hsv.v;
    for (uint8_t i = led_min; i < led_max; i++) {
        const uint8_t *color = working.palette[key_get(&working, i)];
        rgb_matrix_set_color(i, scale8(color[0], val), scale8(color[1], val), scale8(color[2], val));
    }
    return rgb_matrix_check_finished_leds(led_max);
}

static bool perkey_enabled(void) {
    return rgb_matrix_get_mode() == RGB_MATRIX_CUSTOM_PER_KEY;
}

static void perkey_enable(bool enable) {
    if (enable == perkey_enabled()) {
        return;
    }
    if (enable) {
        mode_before = rgb_matrix_get_mode();
        rgb_matrix_mode(RGB_MATRIX_CUSTOM_PER_KEY);
    } else {
        rgb_matrix_mode(mode_before == RGB_MATRIX_CUSTOM_PER_KEY ? RGB_MATRIX_DEFAULT_MODE : mode_before);
    }
}

static void perkey_select(uint8_t profile) {
    if (profile >= PERKEY_PROFILES) {
        return;
    }
    header.active = profile;
    via_update_custom_config(&header, 0, sizeof(header));
    profile_load(profile);
}

void via_custom_value_command_kb(uint8_t *data, uint8_t length) {
    // data = [ command_id, channel_id, value_id, value_data... ]
    uint8_t *command_id = &data[0];
    uint8_t  value_id   = data[2];
    uint8_t *value      = &data[3];

    if (data[1] != id_custom_channel) {
        *command_id = id_unhandled;
        return;
    }

    switch (*command_id) {
        case id_custom_get_value:
            switch (value_id) {
                case PERKEY_INFO:
                    value[0] = header.active;
                    value[1] = PERKEY_PROFILES;
                    value[2] = PERKEY_COLORS;
                    value[3] = RGB_MATRIX_LED_COUNT;
                    value[4] = RGB_MATRIX_CUSTOM_PER_KEY;
                    return;
                case PERKEY_PALETTE:
                    if (value[0] < PERKEY_COLORS) {
                        memcpy(&value[1], working.palette[value[0]], 3);
                        return;
                    }
                    break;
                case PERKEY_KEYS:
                    if (value[1] <= PERKEY_MAX_CHUNK && value[0] + value[1] <= RGB_MATRIX_LED_COUNT) {
                        for (uint8_t i = 0; i < value[1]; i++) {
                            value[2 + i] = key_get(&working, value[0] + i);
                        }
                        return;
                    }
                    break;
                case PERKEY_ENABLE:
                    value[0] = perkey_enabled();
                    return;
            }
            break;
        case id_custom_set_value:
            switch (value_id) {
                case PERKEY_INFO:
                    if (value[0] < PERKEY_PROFILES) {
                        perkey_select(value[0]);
                        return;
                    }
                    break;
                case PERKEY_PALETTE:
                    if (value[0] < PERKEY_COLORS) {
                        memcpy(working.palette[value[0]], &value[1], 3);
                        return;
                    }
                    break;
                case PERKEY_KEYS:
                    if (value[1] <= PERKEY_MAX_CHUNK && value[0] + value[1] <= RGB_MATRIX_LED_COUNT) {
                        for (uint8_t i = 0; i < value[1]; i++) {
                            key_set(&working, value[0] + i, value[2 + i] & 0x0F);
                        }
                        return;
                    }
                    break;
                case PERKEY_ENABLE:
                    perkey_enable(value[0] != 0);
                    return;
            }
            break;
        case id_custom_save:
            via_update_custom_config(&working, profile_offset(header.active), sizeof(working));
            return;
    }
    *command_id = id_unhandled;
}

bool process_record_user(uint16_t keycode, keyrecord_t *record) {
    if (!record->event.pressed) {
        return true;
    }
    switch (keycode) {
        case QK_USER_0:
            perkey_enable(!perkey_enabled());
            return false;
        case QK_USER_1:
            perkey_select((header.active + 1) % PERKEY_PROFILES);
            return false;
    }
    return true;
}
