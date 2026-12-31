import type { ClientModule } from 'claude-code'

type Props = { shape: string; on: string; off: string; ground?: string }

/** One square that blinks once a second, or stays lit where motion is to be reduced. */
const Pulse: ClientModule<Props, { isLit: boolean }> = ({ shape, on, off, ground }, surface) => {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    surface.setState({ isLit: true })
    surface.every(500, () => surface.setState({ isLit: !surface.state?.isLit }))
  }
  return <Text color={surface.isMotionReduced || surface.state?.isLit !== false ? on : off} {...(ground && { backgroundColor: ground })}>{shape}</Text>
}
export default Pulse
