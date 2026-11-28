import type { CommandSpec } from "../types"
import { core } from "./core"
import { system } from "./system"
import { network } from "./network"
import { dev } from "./dev"

export const commands: CommandSpec[] = [...core, ...system, ...network, ...dev]
