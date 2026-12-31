import { Brand } from "@rufa-coder/util/brand"
import { Console } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export default Runtime.handler(Commands.commands.upgrade, () => Console.log(Brand.updateHelp))
