import type { Handle } from 'remix/component';
import {
  HomeVariantA,
  HomeVariantB,
  HomeVariantC,
  PERSONAL_HISTORY_VARIANTS,
} from '../personal-history-prototype-ui.tsx';
import { ButtonLink } from '../ui/button.tsx';
import {
  isProductionBuild,
  resolvePrototypeVariant,
} from '../ui/prototype-switcher.tsx';

export interface HomePageProps {
  url?: URL;
}

export function HomePage(handle: Handle<HomePageProps>) {
  return () => {
    if (isProductionBuild()) {
      return (
        <section className="py-24 text-center">
          <h1 className="mb-6 text-5xl font-bold text-gray-900">
            Create Your Professional Resume
          </h1>
          <p className="mb-8 text-lg text-gray-600">
            Get started with our easy-to-use resume builder.
          </p>
          <ButtonLink href="/info" size="lg">
            Create My Resume
          </ButtonLink>
        </section>
      );
    }

    const variant = resolvePrototypeVariant(
      handle.props.url,
      PERSONAL_HISTORY_VARIANTS,
    );
    if (variant === 'B') return <HomeVariantB variant={variant} />;
    if (variant === 'C') return <HomeVariantC variant={variant} />;
    return <HomeVariantA variant={variant} />;
  };
}
