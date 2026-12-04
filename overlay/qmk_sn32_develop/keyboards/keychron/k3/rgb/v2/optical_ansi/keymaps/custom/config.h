// Copyright 2026 the keychron-k3 overlay authors
// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

// Per-key colour profiles live in VIA's custom config area:
// header (2 bytes) + PERKEY_PROFILES * (16 * 3 palette bytes + 42 key bytes).
#define PERKEY_PROFILES 2
#define VIA_EEPROM_CUSTOM_CONFIG_SIZE (2 + PERKEY_PROFILES * 90)

// Room for the above without shrinking the macro buffer. The logical size
// is also the size of the RAM cache, so this costs 256 bytes of RAM.
#define WEAR_LEVELING_LOGICAL_SIZE 1280
#define WEAR_LEVELING_BACKING_SIZE 2560
