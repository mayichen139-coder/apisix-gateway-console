import { ArrowLeftOutlined } from '@ant-design/icons';
import { Breadcrumb, Button } from 'antd';
import { Link } from 'react-router-dom';

export interface Crumb { label: string; to?: string }
export function BreadcrumbBar({ trail, back }: { trail: Crumb[]; back?: string }) {
  return <div className="breadcrumb-bar">
    {back && <Link to={back}><Button type="text" size="small" icon={<ArrowLeftOutlined aria-hidden="true"  />}>返回</Button></Link>}
    <Breadcrumb items={trail.map(({ label, to }) => ({ title: to ? <Link to={to}>{label}</Link> : label }))} />
  </div>;
}
