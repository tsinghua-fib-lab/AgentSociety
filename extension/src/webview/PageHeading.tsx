import * as React from 'react';
import mark from '../../resources/icon128.png';

type PageHeadingProps = {
  title: string;
  description?: string;
};

export function PageHeading({ title, description }: PageHeadingProps) {
  return (
    <div className="as-page-heading">
      <img width={30} height={30} alt="" src={mark} />
      <div>
        <h1>{title}</h1>
        {description && <div className="as-page-description" title={description}>{description}</div>}
      </div>
    </div>
  );
}
